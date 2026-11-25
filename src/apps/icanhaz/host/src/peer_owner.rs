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
    /// A QUIC client's socket is usually not connected, so its row has no
    /// remote address to match: the lookup is by the peer's port, and
    /// *every* socket bound to that port must be this user's (two accounts
    /// can share a UDP port with `SO_REUSEADDR`).
    Udp,
}

/// Who owns the socket a loopback `peer` reached our `local` address from.
///
/// Read from `/proc` at accept, twice (see [`verdict`]). It is a few
/// hundred bytes a socket on the machine, read once a connection.
// TODO: `sock_diag` (netlink) answers the same by exact lookup, without
// reading every socket's row; worth it if a machine with very many sockets
// makes this slow.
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
    let read = || {
        let (v4, v6) = match protocol {
            Protocol::Tcp => ("/proc/net/tcp", "/proc/net/tcp6"),
            Protocol::Udp => ("/proc/net/udp", "/proc/net/udp6"),
        };
        // The IPv4 table must be readable; a machine without IPv6 has no
        // second one.
        let v4 = std::fs::read_to_string(v4).ok()?;
        let v6 = std::fs::read_to_string(v6).unwrap_or_default();
        Some(sockets_of(protocol, peer, local, &v4, &v6))
    };
    match (read(), read()) {
        (Some(first), Some(second)) => verdict(own, &first, &second),
        _ => PeerOwner::NotThisUser,
    }
}

/// No record to read here: see [`PeerOwner::Unattributable`].
#[cfg(not(target_os = "linux"))]
pub fn peer_owner(_protocol: Protocol, _peer: SocketAddr, _local: SocketAddr) -> PeerOwner {
    PeerOwner::Unattributable
}

/// One socket as a `/proc/net` table lists it.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Socket {
    /// The uid of its owner; 0 once it is orphaned (see [`verdict`]).
    uid: u32,
    /// Its inode; 0 once no process holds it.
    inode: u64,
    /// For TCP, whether the connection is established (state `01`); a
    /// UDP socket is live while it is listed.
    live: bool,
}

/// The peer's sockets among the rows of the two tables (`v4` then `v6`),
/// sorted: for TCP the row of the connection `peer` → `local`; for UDP
/// every socket bound to `peer`'s port, on any address (stricter than the
/// kernel's own matching, on purpose: a socket of another account on that
/// port number is a reason to refuse, wherever it is bound).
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
    let mut found: Vec<Socket> = rows(v4, false)
        .chain(rows(v6, true))
        .filter(|row| match protocol {
            Protocol::Tcp => canonical(row.local) == peer && canonical(row.remote) == local,
            Protocol::Udp => row.local.port() == peer.port(),
        })
        .map(|row| Socket {
            uid: row.uid,
            inode: row.inode,
            live: match protocol {
                // TCP_ESTABLISHED.
                Protocol::Tcp => row.state == 1,
                // A bound UDP socket has no connection to be in (its state
                // reads 07 unconnected, 01 connected): held is enough.
                Protocol::Udp => true,
            },
        })
        .collect();
    found.sort();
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
#[cfg(any(target_os = "linux", test))]
fn verdict(own: u32, first: &[Socket], second: &[Socket]) -> PeerOwner {
    let held = |sockets: &[Socket]| sockets.iter().all(|s| s.inode != 0 && s.live);
    let same = first
        .iter()
        .map(|s| s.inode)
        .eq(second.iter().map(|s| s.inode));
    if first.is_empty() || !same || !held(first) || !held(second) {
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

    /// UDP: every socket on the peer's port, in both tables.
    #[test]
    fn a_udp_port_shared_with_another_account_is_not_this_users() {
        let (peer, local) = (addr("127.0.0.1:50000"), addr("127.0.0.1:7778"));
        let none = addr("0.0.0.0:0");
        let mine = table(&[
            (addr("0.0.0.0:50000"), none, "07", 1000, 21),
            (addr("127.0.0.1:50001"), none, "07", 1001, 22),
        ]);
        let found = sockets_of(Protocol::Udp, peer, local, &mine, "");
        assert_eq!(found.len(), 1);
        assert_eq!(verdict(1000, &found, &found), PeerOwner::ThisUser);
        let shared = table(&[(addr("[::]:50000"), addr("[::]:0"), "07", 1001, 23)]);
        let found = sockets_of(Protocol::Udp, peer, local, &mine, &shared);
        assert_eq!(found.len(), 2);
        assert_eq!(verdict(1000, &found, &found), PeerOwner::NotThisUser);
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
        assert_eq!(peer_owner(Protocol::Udp, peer, local), PeerOwner::ThisUser);
        drop(udp);
        assert_eq!(
            peer_owner(Protocol::Udp, peer, local),
            PeerOwner::NotThisUser,
            "no socket on the port"
        );
    }
}
