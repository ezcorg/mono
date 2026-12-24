// SPDX-License-Identifier: AGPL-3.0-only
//! The one choice of cryptography for TLS: AWS-LC (`aws-lc-rs`), rustls's
//! own default, with its post-quantum key exchange (`X25519MLKEM768`)
//! offered first, as browsers do. A peer without it settles on a classical
//! one.
//!
//! Every TLS configuration witmproxy builds comes from here and names its
//! provider. The process default is installed as well, for the libraries
//! that build their own (salvo, reqwest).

use std::sync::Arc;

use rustls::crypto::{CryptoProvider, aws_lc_rs, aws_lc_rs::kx_group};
#[cfg(test)]
use rustls::{ClientConfig, RootCertStore, client::WantsClientCert};
use rustls::{ConfigBuilder, ServerConfig, WantsVerifier};

/// AWS-LC with the key exchanges in the order browsers offer them to a site.
/// rustls's own puts P-384 before X25519: slower, and unlike any browser.
///
/// As a server rustls does not go by this order: of what a client offers it
/// takes post-quantum first, then P-384. A client with neither ready pays a
/// round trip, on its way to this proxy alone.
fn aws_lc() -> CryptoProvider {
    CryptoProvider {
        kx_groups: vec![
            kx_group::X25519MLKEM768,
            kx_group::X25519,
            kx_group::SECP256R1,
            kx_group::SECP384R1,
        ],
        ..aws_lc_rs::default_provider()
    }
}

/// The provider witmproxy uses.
pub fn provider() -> Arc<CryptoProvider> {
    Arc::new(aws_lc())
}

/// Make [`provider`] the process's default. Harmless when one is installed
/// already: the first stays.
pub fn install_default() {
    let _ = aws_lc().install_default();
}

/// A server's configuration to be, over TLS 1.2 and 1.3.
pub(crate) fn server_config() -> Result<ConfigBuilder<ServerConfig, WantsVerifier>, rustls::Error> {
    ServerConfig::builder_with_provider(provider()).with_safe_default_protocol_versions()
}

/// A client's configuration to be, trusting `roots`, over TLS 1.2 and 1.3.
#[cfg(test)]
pub(crate) fn client_config(roots: RootCertStore) -> ConfigBuilder<ClientConfig, WantsClientCert> {
    ClientConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()
        .expect("the provider has suites for both versions")
        .with_root_certificates(roots)
}

#[cfg(test)]
mod tests {
    use rustls::NamedGroup;
    use tokio::net::{TcpListener, TcpStream};
    use tokio_rustls::{TlsAcceptor, TlsConnector};

    use super::*;
    use crate::cert::CertificateAuthority;
    use crate::proxy::utils::{build_server_tls_for_host, build_upstream_client};
    use crate::test_utils::create_ca_and_config;

    /// The provider as a peer from before post-quantum key exchange has it.
    fn classical() -> Arc<CryptoProvider> {
        let mut provider = aws_lc();
        provider
            .kx_groups
            .retain(|group| group.name() != NamedGroup::X25519MLKEM768);
        Arc::new(provider)
    }

    /// The group agreed when a client on `provider` meets the certificate
    /// witmproxy shows for a site it intercepts.
    async fn intercepted(ca: &CertificateAuthority, provider: Arc<CryptoProvider>) -> NamedGroup {
        let server = build_server_tls_for_host(ca, "www.example.com")
            .await
            .expect("a configuration");
        let mut roots = RootCertStore::empty();
        roots
            .add(ca.get_root_certificate_der().expect("the root").into())
            .expect("the root is a certificate");
        let client = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("suites for both versions")
            .with_root_certificates(roots)
            .with_no_client_auth();
        let (near, far) = tokio::io::duplex(64 * 1024);
        let name = "www.example.com".try_into().expect("a name");
        let connector = TlsConnector::from(Arc::new(client));
        let acceptor = TlsAcceptor::from(Arc::new(server));
        let (client, server) = tokio::join!(connector.connect(name, near), acceptor.accept(far));
        server.expect("the proxy's side");
        let client = client.expect("the client's side");
        let (_, session) = client.get_ref();
        session
            .negotiated_key_exchange_group()
            .expect("the handshake is done")
            .name()
    }

    /// The group agreed when witmproxy's upstream client reaches a site on
    /// `provider`.
    async fn upstream(ca: &CertificateAuthority, provider: Arc<CryptoProvider>) -> NamedGroup {
        let cert = ca
            .get_certificate_for_domain("127.0.0.1")
            .await
            .expect("a certificate");
        let chain = vec![
            cert.cert_der.clone(),
            ca.get_root_certificate_der().expect("the root").into(),
        ];
        let server = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("suites for both versions")
            .with_no_client_auth()
            .with_single_cert(chain, cert.key_der)
            .expect("the certificate and its key");
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        let port = listener.local_addr().expect("bound").port();
        let client = build_upstream_client(ca, None).expect("a client");
        // Never answered over HTTP: the handshake is what is looked at.
        let asking = tokio::spawn(client.get(format!("https://127.0.0.1:{port}/")).send());
        let (tcp, _): (TcpStream, _) = listener.accept().await.expect("the client dials");
        let tls = TlsAcceptor::from(Arc::new(server))
            .accept(tcp)
            .await
            .expect("the handshake");
        asking.abort();
        let (_, session) = tls.get_ref();
        session
            .negotiated_key_exchange_group()
            .expect("the handshake is done")
            .name()
    }

    #[tokio::test]
    async fn both_sides_of_the_proxy_agree_on_a_post_quantum_key() {
        install_default();
        let (ca, _) = create_ca_and_config().await;
        assert_eq!(
            intercepted(&ca, provider()).await,
            NamedGroup::X25519MLKEM768
        );
        assert_eq!(upstream(&ca, provider()).await, NamedGroup::X25519MLKEM768);
    }

    #[tokio::test]
    async fn a_peer_without_post_quantum_keys_still_connects() {
        install_default();
        let (ca, _) = create_ca_and_config().await;
        assert!(!intercepted(&ca, classical()).await.post_quantum_secure());
        assert!(!upstream(&ca, classical()).await.post_quantum_secure());
    }
}
