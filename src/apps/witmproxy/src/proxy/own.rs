// SPDX-License-Identifier: AGPL-3.0-only
//! The proxy's own listeners, and whether a destination is one of them.
//!
//! Traffic addressed to witm itself is tunnelled blind: never intercepted,
//! never shown to a plugin (host review 12, H1, the operator's m82). The
//! CLI's requests to the admin API carry the operator token; a browser on
//! another device that uses witm as its proxy opens the admin API and the CA
//! download through it. A plugin scoped to every host would otherwise see
//! both. Such a CONNECT is not refused: tunnelling it is what makes the admin
//! API reachable through the proxy.
//!
//! What is matched: a destination `host:port` is one of ours when `port` is
//! the port of one of the listeners recorded here (the web server's and the
//! proxy's) and `host`, resolved, has an address of this machine: loopback
//! (`127.0.0.0/8`, `::1`), unspecified (`0.0.0.0`, `::`, which the kernel
//! takes as this machine), or an address of one of its interfaces, read at
//! the time of the check so an interface that came up later (Tailscale)
//! counts. The tunnel then dials the listener itself: its bound address, or
//! loopback when it was bound to every address. The host is resolved only
//! when the port matches, so ordinary CONNECTs pay nothing.
//!
//! A listener bound to loopback alone is still reached under the machine's
//! other addresses (a public host name of this machine, through the proxy):
//! the management UI has always worked that way. The cost: a different
//! program bound to the same port on another address of this machine is
//! shadowed by ours for clients of the proxy.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::OnceLock;

/// Which of the proxy's listeners a destination reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OwnListener {
    /// The web server: the admin API, the CA download.
    Web,
    /// The explicit proxy itself (a tunnel to it carries proxy requests).
    Proxy,
}

/// Where this witm's listeners are bound, filled in as each binds.
#[derive(Debug, Default)]
pub struct OwnListeners {
    web: OnceLock<SocketAddr>,
    proxy: OnceLock<SocketAddr>,
}

impl OwnListeners {
    /// Record the web server's bound address (the first call wins).
    pub fn set_web(&self, addr: SocketAddr) {
        let _ = self.web.set(addr);
    }

    /// Record the proxy's bound address (the first call wins).
    pub fn set_proxy(&self, addr: SocketAddr) {
        let _ = self.proxy.set(addr);
    }

    /// The listeners recorded so far.
    fn bound(&self) -> Vec<(OwnListener, SocketAddr)> {
        [
            (OwnListener::Web, self.web.get()),
            (OwnListener::Proxy, self.proxy.get()),
        ]
        .into_iter()
        .filter_map(|(which, addr)| addr.map(|a| (which, *a)))
        .collect()
    }

    /// Whether `host:port` reaches one of our listeners: which one and the
    /// address to dial for it. `host` is an IP literal (brackets allowed) or
    /// a name, resolved here; a name that does not resolve is not ours.
    pub async fn find(&self, host: &str, port: u16) -> Option<(OwnListener, SocketAddr)> {
        let bound = self.bound();
        if !bound.iter().any(|(_, a)| a.port() == port) {
            return None;
        }
        let host = host.trim_start_matches('[').trim_end_matches(']');
        let resolved: Vec<IpAddr> = match host.parse::<IpAddr>() {
            Ok(ip) => vec![ip],
            Err(_) => tokio::net::lookup_host((host, port))
                .await
                .map(|addrs| addrs.map(|a| a.ip()).collect())
                .unwrap_or_default(),
        };
        own_destination(&bound, &resolved, port, &machine_addresses())
    }

    /// Whether `peer`, an address a connection was made to, is this
    /// proxy's own proxy listener.
    pub fn is_own_proxy(&self, peer: SocketAddr) -> bool {
        matches!(self.find_addr(peer), Some((OwnListener::Proxy, _)))
    }

    /// [`Self::find`] for an address the kernel already gave (the
    /// transparent proxy's original destination): nothing to resolve.
    pub fn find_addr(&self, dest: SocketAddr) -> Option<(OwnListener, SocketAddr)> {
        let bound = self.bound();
        if !bound.iter().any(|(_, a)| a.port() == dest.port()) {
            return None;
        }
        own_destination(&bound, &[dest.ip()], dest.port(), &machine_addresses())
    }
}

/// The listener addresses the configuration names (`--proxy-bind-addr`,
/// `--web-bind-addr`), recorded at start before anything binds, for checks
/// that run before the listeners do (the child daemon's environment).
static CONFIGURED: OnceLock<Vec<SocketAddr>> = OnceLock::new();

/// Record the configured listener addresses (the first call wins). A port
/// of `0` (the default: chosen at bind) stands for "this listener, port not
/// known yet" (critique 6 of item 4's second pass).
pub fn set_configured(addrs: impl IntoIterator<Item = SocketAddr>) {
    let _ = CONFIGURED.set(addrs.into_iter().collect());
}

/// The configured listener addresses, if recorded.
pub fn configured() -> &'static [SocketAddr] {
    CONFIGURED.get().map_or(&[], Vec::as_slice)
}

/// Whether a proxy URL (`HTTPS_PROXY`'s value: `http://host:port`, or bare
/// `host:port`) names one of `listeners` on this machine. The host is an IP
/// literal or resolved here (blocking: called once, at start); a value that
/// does not parse or resolve names none of ours.
pub fn url_names_own_listener(url: &str, listeners: &[SocketAddr]) -> bool {
    use std::net::ToSocketAddrs as _;
    if listeners.is_empty() {
        return false;
    }
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let authority = rest.split('/').next().unwrap_or_default();
    let authority = authority.rsplit_once('@').map_or(authority, |(_, a)| a);
    let Some((host, port)) = authority.rsplit_once(':') else {
        return false;
    };
    let Ok(port) = port.parse::<u16>() else {
        return false;
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let resolved: Vec<IpAddr> = match host.parse::<IpAddr>() {
        Ok(ip) => vec![ip],
        Err(_) => (host, port)
            .to_socket_addrs()
            .map(|addrs| addrs.map(|a| a.ip()).collect())
            .unwrap_or_default(),
    };
    let machine = machine_addresses();
    // A listener whose port is not known yet (bound later, to port 0): any
    // address of this machine may be it, so a proxy URL naming this machine
    // is taken as ours whatever its port.
    if listeners.iter().any(|a| a.port() == 0)
        && resolved.iter().any(|ip| is_this_machine(*ip, &machine))
    {
        return true;
    }
    let bound: Vec<(OwnListener, SocketAddr)> = listeners
        .iter()
        .filter(|a| a.port() != 0)
        .map(|a| (OwnListener::Proxy, *a))
        .collect();
    own_destination(&bound, &resolved, port, &machine).is_some()
}

/// The addresses of this machine's interfaces now. A failure to list them
/// leaves loopback and unspecified, which [`is_this_machine`] knows anyway.
fn machine_addresses() -> Vec<IpAddr> {
    local_ip_address::list_afinet_netifas()
        .map(|ifs| ifs.into_iter().map(|(_, ip)| ip).collect())
        .unwrap_or_default()
}

/// Whether `ip` is this machine: loopback, unspecified, or one of
/// `machine` (its interfaces' addresses). An IPv4-mapped IPv6 address is
/// judged as the IPv4 address it carries.
fn is_this_machine(ip: IpAddr, machine: &[IpAddr]) -> bool {
    let ip = ip.to_canonical();
    ip.is_loopback() || ip.is_unspecified() || machine.iter().any(|m| m.to_canonical() == ip)
}

/// The pure decision behind [`OwnListeners::find`]: `resolved` (the
/// destination's addresses) and `port` against the `bound` listeners and the
/// `machine`'s addresses. Any one resolved address of this machine is
/// enough: a name that also points elsewhere is still kept away from the
/// plugins when the client may be dialing us.
fn own_destination(
    bound: &[(OwnListener, SocketAddr)],
    resolved: &[IpAddr],
    port: u16,
    machine: &[IpAddr],
) -> Option<(OwnListener, SocketAddr)> {
    if !resolved.iter().any(|ip| is_this_machine(*ip, machine)) {
        return None;
    }
    bound
        .iter()
        .find(|(_, a)| a.port() == port)
        .map(|(which, a)| (*which, dial_address(*a)))
}

/// Where to dial a listener: its own address, or loopback of its family when
/// it was bound to every address.
fn dial_address(bound: SocketAddr) -> SocketAddr {
    match bound.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => {
            SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), bound.port())
        }
        IpAddr::V6(ip) if ip.is_unspecified() => {
            SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), bound.port())
        }
        _ => bound,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(s: &str) -> SocketAddr {
        s.parse().expect("a test address")
    }

    fn ip(s: &str) -> IpAddr {
        s.parse().expect("a test address")
    }

    const LAN: &str = "192.168.1.20";

    fn listeners() -> Vec<(OwnListener, SocketAddr)> {
        vec![
            (OwnListener::Web, addr("127.0.0.1:9443")),
            (OwnListener::Proxy, addr("0.0.0.0:8080")),
        ]
    }

    #[test]
    fn loopback_and_the_machines_addresses_on_a_listeners_port_are_ours() {
        let machine = [ip(LAN)];
        for dest in [
            "127.0.0.1",
            "127.0.0.2",
            "::1",
            "0.0.0.0",
            LAN,
            "::ffff:127.0.0.1",
        ] {
            assert_eq!(
                own_destination(&listeners(), &[ip(dest)], 9443, &machine),
                Some((OwnListener::Web, addr("127.0.0.1:9443"))),
                "{dest}"
            );
        }
        // A listener bound to every address is dialed on loopback.
        assert_eq!(
            own_destination(&listeners(), &[ip(LAN)], 8080, &machine),
            Some((OwnListener::Proxy, addr("127.0.0.1:8080")))
        );
    }

    #[test]
    fn another_machine_on_the_same_port_is_not_ours() {
        // The match used to be by port alone: a CONNECT to any host on the
        // web server's port number went to ours.
        let machine = [ip(LAN)];
        assert_eq!(
            own_destination(&listeners(), &[ip("192.168.1.21")], 9443, &machine),
            None
        );
        assert_eq!(
            own_destination(&listeners(), &[ip("2001:db8::1")], 8080, &machine),
            None
        );
        // Nor is this machine on a port we did not bind.
        assert_eq!(
            own_destination(&listeners(), &[ip("127.0.0.1")], 9444, &machine),
            None
        );
        // Nor a name that resolved to nothing.
        assert_eq!(own_destination(&listeners(), &[], 9443, &machine), None);
    }

    #[test]
    fn a_name_with_one_address_of_ours_is_ours() {
        let machine = [ip(LAN)];
        assert_eq!(
            own_destination(&listeners(), &[ip("203.0.113.9"), ip(LAN)], 9443, &machine)
                .map(|(which, _)| which),
            Some(OwnListener::Web)
        );
    }

    /// What a tunnel actually connected to is checked: the proxy port on
    /// loopback is ours (refused), the web port is ours but not the proxy,
    /// another port is not ours.
    /// Critique 6: while a listener's port is not known (the default bind,
    /// port 0), a proxy URL naming this machine is taken as ours at any port;
    /// with the port known, only that port; another machine never.
    #[test]
    fn a_proxy_url_naming_this_machine_is_ours_while_the_port_is_unknown() {
        let unknown = [addr("127.0.0.1:0")];
        assert!(url_names_own_listener("http://127.0.0.1:3128", &unknown));
        assert!(url_names_own_listener("http://localhost:8080", &unknown));
        assert!(!url_names_own_listener("http://192.0.2.7:3128", &unknown));
        let known = [addr("127.0.0.1:8080")];
        assert!(url_names_own_listener("http://127.0.0.1:8080", &known));
        assert!(!url_names_own_listener("http://127.0.0.1:3128", &known));
    }

    #[test]
    fn a_connected_peer_on_the_proxy_port_is_refused() {
        let own = OwnListeners::default();
        own.set_proxy(addr("127.0.0.1:8080"));
        own.set_web(addr("127.0.0.1:8443"));
        assert!(own.is_own_proxy(addr("127.0.0.1:8080")));
        assert!(own.is_own_proxy(addr("[::ffff:127.0.0.1]:8080")));
        assert!(!own.is_own_proxy(addr("127.0.0.1:8443")));
        assert!(!own.is_own_proxy(addr("127.0.0.1:9999")));
    }

    #[tokio::test]
    async fn names_are_resolved_and_ports_filter_first() {
        let own = OwnListeners::default();
        own.set_web(addr("127.0.0.1:9443"));
        assert_eq!(
            own.find("localhost", 9443).await.map(|(w, _)| w),
            Some(OwnListener::Web)
        );
        assert_eq!(
            own.find("[::1]", 9443).await.map(|(w, _)| w),
            Some(OwnListener::Web)
        );
        assert_eq!(own.find("localhost", 1).await, None);
        // An unresolvable name is not ours (and is not an error here).
        assert_eq!(own.find("no-such-host.invalid", 9443).await, None);
        assert_eq!(
            own.find_addr(addr("127.0.0.1:9443")).map(|(w, _)| w),
            Some(OwnListener::Web)
        );
    }
}
