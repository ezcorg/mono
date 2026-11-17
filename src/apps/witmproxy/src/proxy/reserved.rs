// SPDX-License-Identifier: AGPL-3.0-only
//! The reserved name: `witm.invalid` and every name under it.
//!
//! A plugin page is delivered to its plugin as a `request` event for
//! `https://pages.witm.invalid/<path>` (`crate::web::plugin_pages`), built
//! by the host from an authenticated admin API call. The proxy never
//! carries a request for that name, so every such event a plugin sees is
//! one the host built: a web page cannot make the user's browser produce
//! one, and a plugin cannot be handed a forged one (`youtube.md`, "Mission
//! 7: plugin pages on the proxy's own origin").
//!
//! `.invalid` can never be a site (RFC 6761, section 6.4), so refusing it
//! costs no real traffic. It is refused before anything else is decided
//! about the connection: no plugin's scope is consulted, no name is
//! resolved, nothing is dialed.

/// The reserved name; plugin pages are under its `pages.` label.
pub const RESERVED: &str = "witm.invalid";

/// The host of the `request` events plugin pages are delivered as.
pub const PAGES_HOST: &str = "pages.witm.invalid";

/// The body of the 403 a client gets for a reserved name. Fixed: nothing
/// of the request is echoed.
pub const RESERVED_REFUSAL: &str =
    "witmproxy: this name is reserved for the proxy's own pages and is never carried.\n";

/// Whether `host` (a name, possibly with a port, brackets or a trailing
/// dot, in any case) is the reserved name or a name under it.
pub fn is_reserved(host: &str) -> bool {
    let host = host.trim();
    // Userinfo is not the host: everything up to the last `@` goes
    // (critique finding 2: `u:p@pages.witm.invalid:80` was read whole).
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    // A port, when there is one: an IPv6 literal has colons of its own
    // but is never reserved, so only a name's last `:` is a port.
    let host = match host.rsplit_once(':') {
        Some((name, port)) if !name.contains(':') && port.bytes().all(|b| b.is_ascii_digit()) => {
            name
        }
        _ => host,
    };
    let host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    host == RESERVED || host.ends_with(&format!(".{RESERVED}"))
}

/// Whether `event` names the reserved name for its request. Such an event
/// is a page request (`crate::web::plugin_pages`) and nothing else: the
/// chain never matches it to a plugin (a plugin that rewrote a request to
/// the reserved name cannot have the next plugin answer it as a page),
/// and only [`crate::plugins::registry::PluginRegistry::deliver_page`]
/// delivers one.
pub fn is_reserved_event(event: &dyn crate::events::Event) -> bool {
    event.requested_hosts().iter().any(|h| is_reserved(h))
}

/// Whether a client's request names the reserved name: in its target
/// (the authority of a CONNECT or an absolute-form request) or in its
/// `Host` header. Either is enough, so a request cannot pair a harmless
/// target with the reserved `Host` for whatever later reads the header.
pub(crate) fn names_reserved<B>(req: &hyper::Request<B>) -> bool {
    let in_target = req
        .uri()
        .authority()
        .is_some_and(|a| is_reserved(a.as_str()));
    let in_host = req
        .headers()
        .get_all(hyper::header::HOST)
        .iter()
        .any(|v| is_reserved(&String::from_utf8_lossy(v.as_bytes())));
    in_target || in_host
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::Arc;
    use std::time::Duration;

    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    use crate::ProxyServer;
    use crate::test_utils::{create_ca_and_config, create_plugin_registry, register_noop_plugin};

    #[test]
    fn the_reserved_name_in_every_spelling() {
        for host in [
            "witm.invalid",
            "pages.witm.invalid",
            "PAGES.Witm.Invalid",
            "pages.witm.invalid.",
            "pages.witm.invalid:443",
            "a.b.pages.witm.invalid:80",
            " pages.witm.invalid ",
            // Userinfo is not the host (critique finding 2).
            "u@pages.witm.invalid",
            "u:p@pages.witm.invalid:80",
            "a@b@witm.invalid",
        ] {
            assert!(is_reserved(host), "{host}");
        }
        for host in [
            "witm.invalid.example.com",
            "notwitm.invalid",
            "example.invalid",
            "www.youtube.com",
            "127.0.0.1:9443",
            "[::1]:443",
            "pages.witm.invalid@example.com",
            "",
        ] {
            assert!(!is_reserved(host), "{host}");
        }
    }

    /// A proxy whose one plugin (noop) asks to intercept every connection:
    /// without the refusal, a CONNECT for the reserved name would be
    /// intercepted and its requests handed to the plugin.
    async fn proxy_with_a_plugin_for_everything() -> (ProxyServer, tempfile::TempDir) {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let (ca, config) = create_ca_and_config().await;
        let (registry, dir) = create_plugin_registry().await.expect("a registry");
        register_noop_plugin(&registry)
            .await
            .expect("noop registers");
        let mut proxy = ProxyServer::new(ca, Some(Arc::new(registry)), config).expect("a proxy");
        proxy.start().await.expect("the proxy starts");
        (proxy, dir)
    }

    /// Send `request` to the proxy as raw bytes; the status line and the
    /// rest of what came back before the proxy stopped writing.
    async fn exchange(proxy: &ProxyServer, request: &str) -> String {
        let addr = proxy.listen_addr().expect("bound");
        let mut stream = tokio::net::TcpStream::connect(addr)
            .await
            .expect("the proxy accepts");
        stream
            .write_all(request.as_bytes())
            .await
            .expect("the request is written");
        let mut answer = Vec::new();
        let mut chunk = [0u8; 1024];
        // Read until the fixed body is in (or the proxy closes): a 200 to a
        // CONNECT has no body and the proxy holds the tunnel open, so the
        // read ends at the deadline then, and the test sees the 200.
        let _ = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                match stream.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        answer.extend_from_slice(&chunk[..n]);
                        let text = String::from_utf8_lossy(&answer);
                        if text.contains(RESERVED_REFUSAL) || text.starts_with("HTTP/1.1 200") {
                            break;
                        }
                    }
                }
            }
        })
        .await;
        String::from_utf8_lossy(&answer).into_owned()
    }

    #[tokio::test]
    async fn a_connect_for_the_reserved_name_is_refused() {
        let (proxy, _dir) = proxy_with_a_plugin_for_everything().await;
        for authority in [
            "pages.witm.invalid:443",
            "witm.invalid:443",
            "Pages.WITM.invalid.:8443",
        ] {
            let answer = exchange(
                &proxy,
                &format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n\r\n"),
            )
            .await;
            assert!(answer.starts_with("HTTP/1.1 403"), "{authority}: {answer}");
            assert!(answer.ends_with(RESERVED_REFUSAL), "{authority}: {answer}");
        }
        proxy.shutdown().await;
    }

    #[tokio::test]
    async fn a_plain_request_for_the_reserved_name_is_refused() {
        let (proxy, _dir) = proxy_with_a_plugin_for_everything().await;
        for (target, host) in [
            ("http://pages.witm.invalid/review", "pages.witm.invalid"),
            // The request line names another host; the Host header the
            // reserved one: refused all the same.
            ("http://example.invalid/review", "pages.witm.invalid"),
        ] {
            let answer = exchange(
                &proxy,
                &format!("GET {target} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"),
            )
            .await;
            assert!(answer.starts_with("HTTP/1.1 403"), "{target}: {answer}");
            assert!(answer.ends_with(RESERVED_REFUSAL), "{target}: {answer}");
        }
        proxy.shutdown().await;
    }

    /// The transparent proxy reads the name from the ClientHello's SNI: a
    /// connection naming the reserved one is closed before any plugin's
    /// scope is asked, so no certificate for it is ever minted (with the
    /// noop plugin in place, it used to be intercepted). The control, on
    /// the same proxy: a connection whose SNI is an ordinary name is
    /// intercepted as before (the noop plugin's scope matches it, and the
    /// client gets a session under a certificate the proxy's CA minted for
    /// that name), so the refusal is of the reserved name and not of the
    /// test's setup.
    #[tokio::test]
    async fn a_transparent_connection_for_the_reserved_name_is_dropped() {
        use crate::config::TransparentProxyConfig;
        use crate::proxy::egress::{Egress, UpstreamClients};
        use crate::proxy::tenant_resolver::AnonymousResolver;
        use crate::proxy::transparent::TransparentProxy;

        let _ = rustls::crypto::ring::default_provider().install_default();
        let (ca, _config) = create_ca_and_config().await;
        let (registry, _dir) = create_plugin_registry().await.expect("a registry");
        register_noop_plugin(&registry)
            .await
            .expect("noop registers");
        let egress = Arc::new(Egress::permissive());
        let mut transparent = TransparentProxy::new(
            Arc::new(ca.clone()),
            Some(Arc::new(registry)),
            Arc::new(AnonymousResolver),
            Arc::new(UpstreamClients::new(ca.clone(), Arc::clone(&egress))),
            egress,
            TransparentProxyConfig {
                enabled: true,
                listen_addr: Some("127.0.0.1:0".into()),
                interface: None,
                auto_iptables: false,
            },
            Arc::new(tokio::sync::Notify::new()),
        );
        transparent
            .start()
            .await
            .expect("the transparent proxy starts");
        let addr = transparent.listen_addr().expect("bound");

        let mut roots = rustls::RootCertStore::empty();
        roots
            .add(ca.get_root_certificate_der().expect("the root").into())
            .expect("the root is a certificate");
        let tls = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let connector = tokio_rustls::TlsConnector::from(Arc::new(tls));
        let handshake = |name: &'static str| {
            let connector = connector.clone();
            async move {
                let name = rustls::pki_types::ServerName::try_from(name).expect("a name");
                let tcp = tokio::net::TcpStream::connect(addr)
                    .await
                    .expect("the proxy accepts");
                tokio::time::timeout(Duration::from_secs(30), connector.connect(name, tcp)).await
            }
        };
        let ordinary = handshake("www.example.com").await;
        assert!(
            matches!(ordinary, Ok(Ok(_))),
            "an ordinary SNI is intercepted as before: {:?}",
            ordinary.map(|r| r.map(|_| "a session"))
        );
        let reserved = handshake(PAGES_HOST).await;
        assert!(
            matches!(reserved, Ok(Err(_))),
            "no TLS session for the reserved name: {:?}",
            reserved.map(|r| r.map(|_| "a session"))
        );
    }
}
