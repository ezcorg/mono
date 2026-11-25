// SPDX-License-Identifier: AGPL-3.0-only
//! Whose socket is at the far end of a loopback connection (mission 11,
//! item E(a); `docs/agent-2026-11-13/loopback.md`).
//!
//! A loopback port is open to every account on the machine, and nothing on
//! an accepted TCP socket names the peer's account (`SO_PEERCRED` is for
//! Unix sockets). But on loopback the peer's socket is a socket of this
//! machine, and Linux lists every socket with the uid of its owner in
//! `/proc/net/{tcp,udp}` (and `…6`): the row whose local address is our
//! peer's is the peer's end. That owner is the account whose process
//! *created* the socket, which an unprivileged account cannot fake.
//!
//! What this cannot say is in the note: a process of this user is this
//! user whatever it claims, and so is whoever stands behind a forwarder
//! this user runs.
//!
//! Only Linux is read. The parsing below is compiled there and for the
//! tests of it; elsewhere [`peer_owner`] says so and nothing more.

use std::net::SocketAddr;
#[cfg(any(target_os = "linux", test))]
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// What the kernel says of the socket at the far end of a connection this
/// daemon accepted from a loopback address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerOwner {
    /// A process of the daemon's own account made it.
    ThisUser,
    /// Another account's, or the kernel that keeps such a record could not
    /// place it (the peer already closed, it is in another network
    /// namespace, `/proc` is not there). Fail closed: not this user.
    NotThisUser,
    /// This platform keeps no record the daemon reads (anything but
    /// Linux). The caller is judged as before the lookup existed.
    // TODO: macOS has the same fact in `sysctl net.inet.tcp.pcblist_n`
    // (`xsocket_n.so_uid`, what `netstat` reads); Windows in
    // `GetExtendedTcpTable` (the owning process, then its token).
    Unattributable,
}

/// The transport whose table the peer's socket is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Protocol {
    /// A connected socket: exactly one row has the peer's address as its
    /// local one and ours as its remote one.
    Tcp,
    /// A datagram's sender need not have a socket any more when the table
    /// is read, so a row merely *bound* to the peer's port says nothing:
    /// another account can send from a port number and leave it, and what
    /// remains there may be this user's (the daemon's own listener is one
    /// such socket, on its own port number at another loopback address;
    /// mission 11, E fix 1). The peer is this user's only by **its own row
    /// connected to the daemon**: local address the peer's, remote address
    /// ours, and no other socket that could send from its address (one
    /// bound there, or to every address, on its port number). A browser's
    /// QUIC socket is such a row (Chromium 153:
    /// `127.0.0.1:<port> -> 127.0.0.1:7778`, state `01`); a client whose
    /// socket is bound and not connected (Firefox 155) is not placed: its
    /// session is refused before it opens, and a page then uses the
    /// WebSocket.
    Udp,
}

/// Who owns the socket a loopback `peer` reached our `local` address from.
///
/// Read from `/proc`, twice (see [`verdict`]). It is a few hundred bytes a
/// socket on the machine, read for each connection: it blocks, and costs
/// what the machine's socket count costs (a third of a second with 60,000
/// sockets held by anyone), so a listener asks from the connection's own
/// task on a blocking thread, never from its accept loop.
// TODO: `sock_diag` (netlink) answers the same by exact lookup, without
// reading every socket's row.
#[cfg(target_os = "linux")]
pub fn peer_owner(protocol: Protocol, peer: SocketAddr, local: SocketAddr) -> PeerOwner {
    let Ok(own) = icanhaz_client::own_uid() else {
        return PeerOwner::NotThisUser;
    };
    // An owner this user namespace has no name for reads as the overflow
    // uid. A daemon running *as* that uid could not tell such a socket from
    // its own, so it trusts none.
    let overflow = std::fs::read_to_string("/proc/sys/kernel/overflowuid")
        .ok()
        .and_then(|text| text.trim().parse::<u32>().ok());
    if overflow.is_none_or(|overflow| overflow == own) {
        return PeerOwner::NotThisUser;
    }
    let (v4, v6) = match protocol {
        Protocol::Tcp => ("/proc/net/tcp", "/proc/net/tcp6"),
        Protocol::Udp => ("/proc/net/udp", "/proc/net/udp6"),
    };
    judge(protocol, peer, local, own, || {
        tables(std::path::Path::new(v4), std::path::Path::new(v6))
    })
}

/// A protocol's two tables as they read now, IPv4 then IPv6; `None` when
/// they cannot be read. Only a table that is *not there* reads as empty (a
/// machine without IPv6 has no second one). Unreadable for any other
/// reason, the sockets in it are not known: for UDP that could be another
/// account's dual-stack socket on the peer's port number.
#[cfg(any(target_os = "linux", test))]
fn tables(v4: &std::path::Path, v6: &std::path::Path) -> Option<(String, String)> {
    let v4 = std::fs::read_to_string(v4).ok()?;
    let v6 = match std::fs::read_to_string(v6) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(_) => return None,
    };
    Some((v4, v6))
}

/// How many times a peer with no row at all is looked for.
#[cfg(any(target_os = "linux", test))]
const LOOKS: usize = 3;

/// The lookup, over whatever reads the tables (`read`: `/proc`, or a test's
/// tables that change between readings): two readings, one after the
/// other, judged by [`verdict`].
///
/// The tables are not snapshots: the kernel walks them a buffer at a time,
/// and a row can be passed over when other sockets come and go meanwhile.
/// So a peer with *no row at all* in a reading is looked for again,
/// [`LOOKS`] times in all, before it is given up as gone. That helps
/// nobody else: a row that is there is judged as it reads, another
/// account's never reads as this user's, and the answer is always from
/// two readings, one after the other, that both found the peer.
#[cfg(any(target_os = "linux", test))]
fn judge(
    protocol: Protocol,
    peer: SocketAddr,
    local: SocketAddr,
    own: u32,
    mut read: impl FnMut() -> Option<(String, String)>,
) -> PeerOwner {
    let mut reading = || read().map(|(v4, v6)| sockets_of(protocol, peer, local, &v4, &v6));
    for _ in 0..LOOKS {
        let Some(first) = reading() else {
            return PeerOwner::NotThisUser;
        };
        if first.is_empty() {
            continue;
        }
        let Some(second) = reading() else {
            return PeerOwner::NotThisUser;
        };
        // Passed over in the second reading, or gone: look again. Either
        // way nothing is said on one reading alone.
        if second.is_empty() {
            continue;
        }
        return verdict(own, &first, &second);
    }
    PeerOwner::NotThisUser
}

/// No record to read here: see [`PeerOwner::Unattributable`].
#[cfg(not(target_os = "linux"))]
pub fn peer_owner(_protocol: Protocol, _peer: SocketAddr, _local: SocketAddr) -> PeerOwner {
    PeerOwner::Unattributable
}

// ==============================================================================
// Who holds a loopback port (host review 25, finding 1)
// ==============================================================================
//
// An origin such as `http://localhost:5173` is not a name anyone owns: it
// is whoever listens on that port now. A development server stops, another
// account binds the port and serves its own script into the user's open
// tab, and that script *is* the origin: the browser gives it the page's
// storage and its pairing key. The socket to the daemon is the browser's,
// this user's, so the owner of the peer says nothing about it. What does
// is who holds the origin's port.

/// The loopback TCP port an origin names, when its host is this machine's
/// loopback: `localhost`, a name under `.localhost`, an address in
/// `127.0.0.0/8`, `[::1]`. `None` for any other origin (and for one that
/// does not read as `http(s)://host[:port]`): there the browser's word is
/// all there is, as before.
pub fn loopback_origin_port(origin: &str) -> Option<u16> {
    let (scheme, authority) = origin.split_once("://")?;
    let default = match scheme.to_ascii_lowercase().as_str() {
        "http" => 80,
        "https" => 443,
        _ => return None,
    };
    let (host, port) = match authority.strip_prefix('[') {
        // `[::1]` or `[::1]:5173`.
        Some(bracketed) => {
            let (host, rest) = bracketed.split_once(']')?;
            (host, rest.strip_prefix(':'))
        }
        None => match authority.rsplit_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (authority, None),
        },
    };
    let port = match port {
        Some(port) => port.parse().ok()?,
        None if authority.ends_with(']') || !authority.contains(']') => default,
        None => return None,
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let loopback = host == "localhost"
        || host.ends_with(".localhost")
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.to_canonical().is_loopback());
    loopback.then_some(port)
}

/// Who holds a loopback TCP port, by the listeners on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortHolder {
    /// Something listens there, and every listener is this user's.
    ThisUser,
    /// Another account listens there (alone, or beside this user), nobody
    /// does, or the table could not be read. Fail closed: whoever serves
    /// that port now is not known to be this user.
    NotThisUser,
    /// This platform keeps no record the daemon reads (anything but
    /// Linux): judged as before the lookup existed.
    Unattributable,
}

/// Who holds loopback TCP port `port`: every listener on it, at a loopback
/// address or at every address, in both tables, read twice as
/// [`peer_owner`] reads. Blocking, and as costly: ask from a blocking
/// thread.
#[cfg(target_os = "linux")]
pub fn port_holder(port: u16) -> PortHolder {
    let Ok(own) = icanhaz_client::own_uid() else {
        return PortHolder::NotThisUser;
    };
    let overflow = std::fs::read_to_string("/proc/sys/kernel/overflowuid")
        .ok()
        .and_then(|text| text.trim().parse::<u32>().ok());
    if overflow.is_none_or(|overflow| overflow == own) {
        return PortHolder::NotThisUser;
    }
    let read = || {
        tables(
            std::path::Path::new("/proc/net/tcp"),
            std::path::Path::new("/proc/net/tcp6"),
        )
        .map(|(v4, v6)| listeners(port, &v4, &v6))
    };
    match (read(), read()) {
        (Some(first), Some(second)) => holder(own, &first, &second),
        _ => PortHolder::NotThisUser,
    }
}

/// No record to read here: see [`PortHolder::Unattributable`].
#[cfg(not(target_os = "linux"))]
pub fn port_holder(_port: u16) -> PortHolder {
    PortHolder::Unattributable
}

/// The listeners on `port` (state `0A`) at a loopback address or at every
/// address, in the two tables, sorted, each inode once.
#[cfg(any(target_os = "linux", test))]
fn listeners(port: u16, v4: &str, v6: &str) -> Vec<Socket> {
    let mut found: Vec<Socket> = rows(v4, false)
        .chain(rows(v6, true))
        .filter(|row| {
            let ip = row.local.ip().to_canonical();
            // TCP_LISTEN.
            row.state == 0x0A
                && row.local.port() == port
                && (ip.is_loopback() || ip.is_unspecified())
        })
        .map(|row| Socket {
            uid: row.uid,
            inode: row.inode,
            live: true,
        })
        .collect();
    found.sort();
    found.dedup();
    found
}

/// The judgement on a port's listeners, from two readings: someone listens,
/// the same sockets both times, each with an inode, and all this user's.
#[cfg(any(target_os = "linux", test))]
fn holder(own: u32, first: &[Socket], second: &[Socket]) -> PortHolder {
    if first.is_empty() || first != second || first.iter().any(|s| s.inode == 0 || s.uid != own) {
        PortHolder::NotThisUser
    } else {
        PortHolder::ThisUser
    }
}

/// One socket as a `/proc/net` table lists it.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Socket {
    /// The uid of its owner; 0 once it is orphaned (see [`verdict`]).
    uid: u32,
    /// Its inode; 0 once no process holds it.
    inode: u64,
    /// Whether it is the peer's end of a connection to us: for TCP always
    /// the right pair of addresses (only that row is taken), so whether it
    /// is established (state `01`); for UDP whether this socket on the
    /// peer's port number is the peer's own and connected to the daemon.
    live: bool,
}

/// The peer's sockets among the rows of the two tables (`v4` then `v6`),
/// sorted: for TCP the row of the connection `peer` → `local`; for UDP
/// every socket that could send from `peer`'s address (bound to it, or to
/// every address, on its port number; whoever owns it), each marked for
/// whether it is the peer's own, connected to `local`.
#[cfg(any(target_os = "linux", test))]
fn sockets_of(
    protocol: Protocol,
    peer: SocketAddr,
    local: SocketAddr,
    v4: &str,
    v6: &str,
) -> Vec<Socket> {
    let canonical = |addr: SocketAddr| SocketAddr::new(addr.ip().to_canonical(), addr.port());
    let (peer, local) = (canonical(peer), canonical(local));
    // Where a row connected to the daemon points: the daemon's address, or,
    // for a daemon bound to every address, its port at a loopback one.
    let to_us = |remote: SocketAddr| {
        if local.ip().is_unspecified() {
            remote.port() == local.port() && remote.ip().is_loopback()
        } else {
            remote == local
        }
    };
    let mut found: Vec<Socket> = rows(v4, false)
        .chain(rows(v6, true))
        .filter(|row| match protocol {
            Protocol::Tcp => canonical(row.local) == peer && canonical(row.remote) == local,
            // Every socket that could send from the peer's address: one
            // bound to that very address, or to every address, on its port
            // number. One bound to *another* address on that number (which
            // any account can do beside a connected socket) cannot send as
            // the peer and is nobody here: counting it let another account
            // have this user's page refused (host review 25, 4).
            Protocol::Udp => {
                row.local.port() == peer.port()
                    && (row.local.ip().to_canonical() == peer.ip()
                        || row.local.ip().is_unspecified())
            }
        })
        .map(|row| Socket {
            uid: row.uid,
            inode: row.inode,
            live: match protocol {
                // TCP_ESTABLISHED.
                Protocol::Tcp => row.state == 1,
                // A UDP socket's state reads 07 bound, 01 connected.
                Protocol::Udp => {
                    row.state == 1 && canonical(row.local) == peer && to_us(canonical(row.remote))
                }
            },
        })
        .collect();
    found.sort();
    // One socket is one row, but a table walked while it changes can show a
    // row twice as well as not at all: the same inode is the same socket.
    found.dedup();
    found
}

/// The one judgement, from two readings of the peer's sockets.
///
/// **Why two.** A socket no process holds any more (the peer closed while
/// we still hold our end) stays in the table for a while and reads as
/// `uid 0, inode 0`: an orphan looks like root's. So a row counts only
/// with an inode (and, for TCP, established). The kernel reads the uid and
/// the inode one after the other, not together, and losing the owner is
/// one-way: if the *second* reading still shows the same inode, the socket
/// had its owner all through the first, so the first reading's uid was the
/// owner's and not an orphan's zero. Without this a daemon running as root
/// could take a just-closed socket of another account for its own.
///
/// **Exactly one socket.** The peer is one socket: its end of the TCP
/// connection, or for UDP the one socket that can send from its address,
/// which must be its own and connected to us (`live`). Anything beside it
/// there, and the peer is not placed.
#[cfg(any(target_os = "linux", test))]
fn verdict(own: u32, first: &[Socket], second: &[Socket]) -> PeerOwner {
    let held = |sockets: &[Socket]| sockets.iter().all(|s| s.inode != 0 && s.live);
    let same = first
        .iter()
        .map(|s| s.inode)
        .eq(second.iter().map(|s| s.inode));
    if first.len() != 1 || !same || !held(first) || !held(second) {
        return PeerOwner::NotThisUser;
    }
    if first.iter().all(|s| s.uid == own) {
        PeerOwner::ThisUser
    } else {
        PeerOwner::NotThisUser
    }
}

/// A row of a `/proc/net` socket table.
#[cfg(any(target_os = "linux", test))]
struct Row {
    local: SocketAddr,
    remote: SocketAddr,
    state: u8,
    uid: u32,
    inode: u64,
}

/// The rows of a `/proc/net/{tcp,udp}` table (`v6`: of its `…6` twin),
/// after the header line. The columns both protocols share:
///
/// ```text
/// sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
///  0: 0100007F:1F41 0100007F:B2C8 01 00000000:00000000 00:00000000 00000000  1000        0 48213 …
/// ```
///
/// A row that does not read is skipped: it then matches nothing, and a
/// peer with no row is not this user.
#[cfg(any(target_os = "linux", test))]
fn rows(table: &str, v6: bool) -> impl Iterator<Item = Row> + '_ {
    table.lines().skip(1).filter_map(move |line| {
        let mut columns = line.split_whitespace();
        let local = address(columns.nth(1)?, v6)?;
        let remote = address(columns.next()?, v6)?;
        let state = u8::from_str_radix(columns.next()?, 16).ok()?;
        let uid = columns.nth(3)?.parse().ok()?;
        let inode = columns.nth(1)?.parse().ok()?;
        Some(Row {
            local,
            remote,
            state,
            uid,
            inode,
        })
    })
}

/// `0100007F:1F41`, or the 32 hex digits of an IPv6 address and a port.
/// The kernel prints each 32-bit word of the address as the number this
/// machine reads it as, so the bytes are that number's in native order.
#[cfg(any(target_os = "linux", test))]
fn address(text: &str, v6: bool) -> Option<SocketAddr> {
    let (ip, port) = text.split_once(':')?;
    let port = u16::from_str_radix(port, 16).ok()?;
    let word = |hex: &str| Some(u32::from_str_radix(hex, 16).ok()?.to_ne_bytes());
    let ip = if v6 {
        if ip.len() != 32 || !ip.is_ascii() {
            return None;
        }
        let mut bytes = [0u8; 16];
        for (i, four) in bytes.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            *four = word(ip.get(i * 8..i * 8 + 8)?)?;
        }
        IpAddr::V6(Ipv6Addr::from(bytes))
    } else {
        if ip.len() != 8 {
            return None;
        }
        IpAddr::V4(Ipv4Addr::from(word(ip)?))
    };
    Some(SocketAddr::new(ip, port))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(text: &str) -> SocketAddr {
        text.parse().expect("an address")
    }

    /// The table's own spelling of an address, as the kernel prints it on
    /// this machine: what the parser must read back.
    fn spelled(addr: SocketAddr) -> String {
        let words = |bytes: &[u8]| {
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|four| format!("{:08X}", u32::from_ne_bytes(*four)))
                .collect::<String>()
        };
        match addr.ip() {
            IpAddr::V4(ip) => format!("{}:{:04X}", words(&ip.octets()), addr.port()),
            IpAddr::V6(ip) => format!("{}:{:04X}", words(&ip.octets()), addr.port()),
        }
    }

    fn table(rows: &[(SocketAddr, SocketAddr, &str, u32, u64)]) -> String {
        let mut text = String::from(
            "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n",
        );
        for (i, (local, remote, state, uid, inode)) in rows.iter().enumerate() {
            text.push_str(&format!(
                "{i:4}: {} {} {state} 00000000:00000000 00:00000000 00000000 {uid:5}        0 {inode} 1 0000000000000000 20 4 30 10 -1\n",
                spelled(*local),
                spelled(*remote),
            ));
        }
        text
    }

    #[test]
    fn an_address_reads_as_the_kernel_prints_it() {
        for text in [
            "127.0.0.1:7777",
            "10.1.2.3:443",
            "[::1]:7777",
            "[fe80::1]:9",
        ] {
            let a = addr(text);
            assert_eq!(address(&spelled(a), a.is_ipv6()), Some(a), "{text}");
        }
        assert_eq!(address("0100007F", false), None, "no port");
        assert_eq!(address("0100007F:zz", false), None);
        assert_eq!(address("7F:1F41", false), None, "a short address");
        assert_eq!(address("0100007F:1F41", true), None, "not an IPv6 one");
    }

    /// The peer's end is the row with the two addresses the other way
    /// round; our own end (owned by us) and other connections are not it.
    #[test]
    fn the_tcp_row_is_the_peers_end_of_this_connection() {
        let (peer, local) = (addr("127.0.0.1:40000"), addr("127.0.0.1:7777"));
        let v4 = table(&[
            (local, peer, "01", 1000, 11),
            (peer, local, "01", 1001, 12),
            (addr("127.0.0.1:40001"), local, "01", 1000, 13),
            (peer, addr("127.0.0.1:7778"), "01", 1000, 14),
        ]);
        let found = sockets_of(Protocol::Tcp, peer, local, &v4, "");
        assert_eq!(
            found,
            vec![Socket {
                uid: 1001,
                inode: 12,
                live: true
            }]
        );
        assert_eq!(verdict(1001, &found, &found), PeerOwner::ThisUser);
        assert_eq!(verdict(1000, &found, &found), PeerOwner::NotThisUser);
    }

    /// A table walked while sockets come and go can show a row twice: that
    /// is still one socket, and this user's peer is not refused for it.
    #[test]
    fn a_row_read_twice_is_one_socket() {
        let (peer, local) = (addr("127.0.0.1:40000"), addr("127.0.0.1:7777"));
        let twice = table(&[(peer, local, "01", 1000, 12), (peer, local, "01", 1000, 12)]);
        let found = sockets_of(Protocol::Tcp, peer, local, &twice, "");
        assert_eq!(found.len(), 1);
        assert_eq!(verdict(1000, &found, &found), PeerOwner::ThisUser);
        // Two sockets are two, whatever else they share.
        let two = table(&[(peer, local, "01", 1000, 12), (peer, local, "01", 1000, 13)]);
        let found = sockets_of(Protocol::Tcp, peer, local, &two, "");
        assert_eq!(verdict(1000, &found, &found), PeerOwner::NotThisUser);
    }

    /// A v4 connection on a dual-stack socket is listed in the v6 table
    /// under its mapped address.
    #[test]
    fn a_mapped_address_is_the_same_connection() {
        let (peer, local) = (addr("127.0.0.1:40000"), addr("127.0.0.1:7777"));
        let v6 = table(&[(
            addr("[::ffff:127.0.0.1]:40000"),
            addr("[::ffff:127.0.0.1]:7777"),
            "01",
            1000,
            12,
        )]);
        let found = sockets_of(Protocol::Tcp, peer, local, "", &v6);
        assert_eq!(verdict(1000, &found, &found), PeerOwner::ThisUser);
    }

    /// A live socket of root's is root's: a daemon that is not root does
    /// not take it for its own (and an orphan reads the same `uid 0`).
    #[test]
    fn a_root_owned_row_is_not_another_users() {
        let (peer, local) = (addr("127.0.0.1:40000"), addr("127.0.0.1:7777"));
        let roots = sockets_of(
            Protocol::Tcp,
            peer,
            local,
            &table(&[(peer, local, "01", 0, 12)]),
            "",
        );
        assert_eq!(verdict(1000, &roots, &roots), PeerOwner::NotThisUser);
        assert_eq!(verdict(0, &roots, &roots), PeerOwner::ThisUser);
    }

    /// [`judge`] reads twice, and the second reading is its own: a socket
    /// that lost its owner between the two is not this user's. (With one
    /// reading used twice this would say "this user".)
    #[test]
    fn the_two_readings_are_two() {
        let (peer, local) = (addr("127.0.0.1:40000"), addr("127.0.0.1:7777"));
        let live = table(&[(peer, local, "01", 1000, 12)]);
        let orphan = table(&[(peer, local, "05", 0, 0)]);
        let empty = table(&[]);
        // What `judge` says of a table that reads as each of `readings` in
        // turn (then as the last for ever), and how many times it read.
        let judged = |readings: &[Option<&String>]| {
            let mut read = 0;
            let verdict = judge(Protocol::Tcp, peer, local, 1000, || {
                let now = readings[read.min(readings.len() - 1)];
                read += 1;
                now.map(|v4| (v4.clone(), String::new()))
            });
            (verdict, read)
        };
        assert_eq!(judged(&[Some(&live)]), (PeerOwner::ThisUser, 2));
        assert_eq!(
            judged(&[Some(&live), Some(&orphan)]),
            (PeerOwner::NotThisUser, 2),
            "the socket lost its owner between the readings"
        );
        // Gone by the second reading: looked for again, and given up.
        assert_eq!(
            judged(&[Some(&live), Some(&empty)]),
            (PeerOwner::NotThisUser, 4)
        );
        // Passed over in the second reading only: judged by the next two.
        assert_eq!(
            judged(&[Some(&live), Some(&empty), Some(&live)]),
            (PeerOwner::ThisUser, 4)
        );
        assert_eq!(
            judged(&[Some(&live), Some(&empty), Some(&live), Some(&orphan)]),
            (PeerOwner::NotThisUser, 4)
        );
        assert_eq!(
            judged(&[Some(&live), None]),
            (PeerOwner::NotThisUser, 2),
            "the second reading failed"
        );
        assert_eq!(judged(&[None]), (PeerOwner::NotThisUser, 1));
        // A row passed over once is looked for again, and judged by two
        // readings of its own; a peer that is gone is given up.
        assert_eq!(
            judged(&[Some(&empty), Some(&live)]),
            (PeerOwner::ThisUser, 3)
        );
        assert_eq!(judged(&[Some(&empty)]), (PeerOwner::NotThisUser, LOOKS));
        // Looking again places nobody else: an orphan is judged as it reads.
        assert_eq!(judged(&[Some(&orphan)]), (PeerOwner::NotThisUser, 2));
    }

    /// Only a table that is not there reads as empty.
    #[test]
    fn a_table_that_cannot_be_read_is_not_an_empty_one() {
        let dir = tempfile::tempdir().expect("tempdir");
        let v4 = dir.path().join("tcp");
        std::fs::write(&v4, "header\n").expect("write");
        assert_eq!(
            tables(&v4, &dir.path().join("tcp6")),
            Some(("header\n".to_string(), String::new())),
            "no IPv6 on this machine"
        );
        // There, and unreadable (a directory stands in for any other error).
        assert_eq!(tables(&v4, dir.path()), None);
        assert_eq!(tables(&dir.path().join("none"), &v4), None);
    }

    /// What was seen on this kernel after the peer closed: `uid 0, inode
    /// 0`, state `05`. Root's daemon must not read that as its own.
    #[test]
    fn an_orphaned_row_is_nobodys() {
        let (peer, local) = (addr("127.0.0.1:40000"), addr("127.0.0.1:7777"));
        let live = sockets_of(
            Protocol::Tcp,
            peer,
            local,
            &table(&[(peer, local, "01", 0, 12)]),
            "",
        );
        let orphan = sockets_of(
            Protocol::Tcp,
            peer,
            local,
            &table(&[(peer, local, "05", 0, 0)]),
            "",
        );
        assert_eq!(verdict(0, &live, &live), PeerOwner::ThisUser);
        assert_eq!(verdict(0, &orphan, &orphan), PeerOwner::NotThisUser);
        assert_eq!(
            verdict(0, &live, &orphan),
            PeerOwner::NotThisUser,
            "orphaned between the readings: the first uid may be an orphan's"
        );
        // Established but already without an inode, and the other way.
        for (state, inode) in [("01", 0), ("08", 12)] {
            let odd = sockets_of(
                Protocol::Tcp,
                peer,
                local,
                &table(&[(peer, local, state, 0, inode)]),
                "",
            );
            assert_eq!(verdict(0, &odd, &odd), PeerOwner::NotThisUser, "{state}");
        }
        assert_eq!(verdict(0, &[], &[]), PeerOwner::NotThisUser, "no row");
    }

    /// UDP: this user's only by the peer's own row, connected to the
    /// daemon, with nothing else on that port number. What is refused here
    /// is each way another account could otherwise be taken for this user.
    #[test]
    fn a_udp_peer_is_this_users_only_by_its_row_connected_to_the_daemon() {
        const ME: u32 = 1000;
        const OTHER: u32 = 1001;
        let daemon = addr("127.0.0.1:7778");
        let none = addr("0.0.0.0:0");
        // The daemon's own listener: this user's socket on port 7778.
        let listener = (daemon, none, "07", ME, 20);
        let judged = |peer: SocketAddr, at: SocketAddr, v4: &[_], v6: &[_]| {
            let found = sockets_of(Protocol::Udp, peer, at, &table(v4), &table(v6));
            verdict(ME, &found, &found)
        };

        // A browser's QUIC socket as Chromium makes it: connected to us.
        let peer = addr("127.0.0.1:50000");
        let browser = (peer, daemon, "01", ME, 21);
        assert_eq!(
            judged(peer, daemon, &[listener, browser], &[]),
            PeerOwner::ThisUser
        );

        // The vacated port (the critique's walk): another account sent
        // from another loopback address on the daemon's own port number and
        // closed its socket. All that is left on that number is the
        // daemon's listener, which is this user's and is not the peer.
        let squatter = addr("127.0.0.2:7778");
        assert_eq!(
            judged(squatter, daemon, &[listener], &[]),
            PeerOwner::NotThisUser,
            "a vacated port: the daemon's own socket vouched for the peer"
        );
        // And while it is still bound.
        assert_eq!(
            judged(
                squatter,
                daemon,
                &[listener, (squatter, none, "07", OTHER, 22)],
                &[]
            ),
            PeerOwner::NotThisUser
        );
        // This user's own socket, bound and not connected (what the
        // `wtransport` client makes): its row could as well be someone
        // else's who was there a moment ago, so it is not placed.
        assert_eq!(
            judged(peer, daemon, &[listener, (peer, none, "07", ME, 21)], &[]),
            PeerOwner::NotThisUser,
            "an unconnected socket was placed"
        );
        // Connected, but to something else; and another account's.
        assert_eq!(
            judged(
                peer,
                daemon,
                &[(peer, addr("127.0.0.1:9999"), "01", ME, 21)],
                &[]
            ),
            PeerOwner::NotThisUser
        );
        assert_eq!(
            judged(peer, daemon, &[(peer, daemon, "01", OTHER, 21)], &[]),
            PeerOwner::NotThisUser
        );
        // Connected to us, with anything else on that port number, on any
        // address, in either table, whoever owns it (two accounts can share
        // a UDP port with `SO_REUSEADDR`, which checks no uid).
        for (other, uid) in [("[::]:50000", OTHER), ("[::]:50000", ME)] {
            assert_eq!(
                judged(
                    peer,
                    daemon,
                    &[browser],
                    &[(addr(other), addr("[::]:0"), "07", uid, 23)]
                ),
                PeerOwner::NotThisUser,
                "shared with uid {uid}"
            );
        }
        // A socket on that port number at *another* address cannot send as
        // the peer: it is nobody here, and cannot have this user's page
        // refused (host review 25, 4). One bound to every address can.
        for elsewhere in ["127.0.0.3:50000", "10.0.0.7:50000"] {
            assert_eq!(
                judged(
                    peer,
                    daemon,
                    &[browser, (addr(elsewhere), none, "07", OTHER, 24)],
                    &[]
                ),
                PeerOwner::ThisUser,
                "{elsewhere} had the peer refused"
            );
        }
        assert_eq!(
            judged(
                peer,
                daemon,
                &[browser],
                &[(addr("[::1]:50000"), addr("[::]:0"), "07", OTHER, 24)]
            ),
            PeerOwner::ThisUser,
            "[::1]:50000 had the peer refused"
        );
        assert_eq!(
            judged(
                peer,
                daemon,
                &[browser, (addr("0.0.0.0:50000"), none, "07", OTHER, 24)],
                &[]
            ),
            PeerOwner::NotThisUser
        );
        // Even a second socket of this user's, connected to us from the
        // same address: the peer is one socket, alone on its number.
        assert_eq!(
            judged(peer, daemon, &[browser, (peer, daemon, "01", ME, 25)], &[]),
            PeerOwner::NotThisUser,
            "two sockets on the peer's port number"
        );
        // A daemon bound to every address is reached on its port at a
        // loopback address.
        let everywhere = addr("0.0.0.0:7778");
        assert_eq!(
            judged(peer, everywhere, &[browser], &[]),
            PeerOwner::ThisUser
        );
        assert_eq!(
            judged(
                peer,
                everywhere,
                &[(peer, addr("127.0.0.1:7779"), "01", ME, 21)],
                &[]
            ),
            PeerOwner::NotThisUser
        );
    }

    #[test]
    fn a_loopback_origin_names_its_port() {
        for (origin, port) in [
            ("http://localhost:5173", Some(5173)),
            ("http://LOCALHOST:5173", Some(5173)),
            ("http://localhost", Some(80)),
            ("https://localhost", Some(443)),
            ("http://notes.localhost:8080", Some(8080)),
            ("http://localhost.:8080", Some(8080)),
            ("http://127.0.0.1:7000", Some(7000)),
            ("http://127.8.9.10:7000", Some(7000)),
            ("http://[::1]:7000", Some(7000)),
            ("http://[::1]", Some(80)),
            ("http://[::ffff:127.0.0.1]:7000", Some(7000)),
            // Not this machine's loopback, or not such an origin at all.
            ("https://notes.example.com", None),
            ("http://localhost.example.com:5173", None),
            ("http://notlocalhost:5173", None),
            ("http://10.0.0.1:5173", None),
            ("http://[::2]:5173", None),
            ("http://localhost:port", None),
            ("http://localhost:99999", None),
            ("tauri://localhost", None),
            ("null", None),
            ("", None),
        ] {
            assert_eq!(loopback_origin_port(origin), port, "{origin}");
        }
    }

    /// Who holds a port: every listener on it at a loopback or wildcard
    /// address must be this user's, and someone must be listening.
    #[test]
    fn a_port_is_this_users_when_every_listener_on_it_is() {
        const ME: u32 = 1000;
        const OTHER: u32 = 1001;
        let none = addr("0.0.0.0:0");
        let held = |v4: &[_], v6: &[_]| {
            let found = listeners(5173, &table(v4), &table(v6));
            holder(ME, &found, &found)
        };
        let mine = (addr("127.0.0.1:5173"), none, "0A", ME, 31);
        assert_eq!(held(&[mine], &[]), PortHolder::ThisUser);
        assert_eq!(
            held(&[(addr("0.0.0.0:5173"), none, "0A", ME, 31)], &[]),
            PortHolder::ThisUser
        );
        // Nobody listens: whoever served the origin is gone.
        assert_eq!(held(&[], &[]), PortHolder::NotThisUser);
        // A connection *to* the port is not a listener on it; nor is
        // another port's, or one at an address that is not loopback.
        assert_eq!(
            held(
                &[
                    (
                        addr("127.0.0.1:5173"),
                        addr("127.0.0.1:40000"),
                        "01",
                        ME,
                        32
                    ),
                    (addr("127.0.0.1:5174"), none, "0A", ME, 33),
                    (addr("10.0.0.7:5173"), none, "0A", ME, 34),
                ],
                &[]
            ),
            PortHolder::NotThisUser
        );
        // Another account's listener, alone or beside this user's (on
        // `[::1]`, which `localhost` also names), in either table.
        assert_eq!(
            held(&[(addr("127.0.0.1:5173"), none, "0A", OTHER, 35)], &[]),
            PortHolder::NotThisUser
        );
        for theirs in ["[::1]:5173", "[::]:5173"] {
            assert_eq!(
                held(&[mine], &[(addr(theirs), addr("[::]:0"), "0A", OTHER, 36)]),
                PortHolder::NotThisUser,
                "{theirs}"
            );
        }
        // A listener that changed between the readings is not vouched for.
        let first = listeners(5173, &table(&[mine]), "");
        let second = listeners(
            5173,
            &table(&[(addr("127.0.0.1:5173"), none, "0A", ME, 37)]),
            "",
        );
        assert_eq!(holder(ME, &first, &second), PortHolder::NotThisUser);
    }

    /// Against the real table: a port this process listens on is this
    /// user's; one nobody listens on is not.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_port_this_process_listens_on_is_this_users() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        assert_eq!(port_holder(port), PortHolder::ThisUser);
        drop(listener);
        assert_eq!(port_holder(port), PortHolder::NotThisUser);
    }

    /// Against the real tables: a socket this process made is this user's,
    /// TCP and UDP.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_socket_this_process_made_is_this_users() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let client =
            std::net::TcpStream::connect(listener.local_addr().expect("addr")).expect("connect");
        let (accepted, peer) = listener.accept().expect("accept");
        let local = accepted.local_addr().expect("local");
        assert_eq!(
            peer_owner(Protocol::Tcp, peer, local),
            PeerOwner::ThisUser,
            "{peer} -> {local}"
        );
        // The connection the other way round is our own end: also ours,
        // and a pair nobody holds is nobody's.
        let nobody = SocketAddr::new(peer.ip(), 1);
        assert_eq!(
            peer_owner(Protocol::Tcp, nobody, local),
            PeerOwner::NotThisUser
        );
        // Closed by the peer while we hold our end: an orphan, or gone.
        drop(client);
        assert_eq!(
            peer_owner(Protocol::Tcp, peer, local),
            PeerOwner::NotThisUser,
            "a closed peer is not placed"
        );

        let udp = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind");
        let server = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind");
        let (peer, local) = (
            udp.local_addr().expect("addr"),
            server.local_addr().expect("addr"),
        );
        // Bound and not connected: not placed. Connected to the server: ours.
        assert_eq!(
            peer_owner(Protocol::Udp, peer, local),
            PeerOwner::NotThisUser,
            "an unconnected socket was placed"
        );
        udp.connect(local).expect("connect");
        assert_eq!(peer_owner(Protocol::Udp, peer, local), PeerOwner::ThisUser);
        drop(udp);
        assert_eq!(
            peer_owner(Protocol::Udp, peer, local),
            PeerOwner::NotThisUser,
            "no socket on the port"
        );
    }
}
