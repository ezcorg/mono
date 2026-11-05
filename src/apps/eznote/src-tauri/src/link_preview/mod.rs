// SPDX-License-Identifier: AGPL-3.0-only
//! Link previews for the editor: the `link_preview` command fetches a page
//! and answers with its Open Graph preview (`parse.rs`), or `null`. The
//! frontend wires the editor's `linkPreview.fetch` to it (src/App.tsx).
//!
//! What it does, and what it never does:
//!
//! - `http(s)` only; a host that is, or resolves to, an address on this
//!   machine or its network (loopback, private, link-local, unique-local)
//!   is refused, at every redirect too, so a note cannot make eznote probe
//!   the LAN. (A name that resolves differently between the check and the
//!   connection, DNS rebinding, is not caught: the check is a lookup.)
//! - Redirects are followed by hand, five at most, each checked as above.
//! - A GET with a plain User-Agent and `Accept: text/html`: no cookies (the
//!   client keeps no jar), no referrer, no credentials, nothing of the note.
//! - `text/html` (or XHTML) only; the first 512 KB of the body, then the
//!   connection is dropped; 8 seconds in all (the editor aborts at 8 too).
//!
//! The editor decides when to ask (a URL on its own line, a link pointed at)
//! and caches the answer; this command keeps nothing.

mod parse;

pub use parse::{decode_html, parse_link_preview, LinkPreview};

use anyhow::{bail, Context, Result};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;
use url::Url;

const USER_AGENT: &str = concat!("eznote/", env!("CARGO_PKG_VERSION"), " (link preview)");
const MAX_PAGE_BYTES: usize = 512 * 1024;
const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_REDIRECTS: usize = 5;
/// The whole fetch, lookups and redirects included.
const TOTAL_TIMEOUT: Duration = Duration::from_secs(15);

/// Whether `ip` is this machine's or its network's, or otherwise not a
/// public unicast address: loopback, private, link-local, shared (CGNAT),
/// benchmarking, reserved, multicast, unspecified; for IPv6 also
/// unique-local, site-local, and the forms that carry an IPv4 address
/// (mapped, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`), judged by that address.
fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || a == 0
                || (a == 100 && (64..=127).contains(&b))
                || (a == 198 && (18..=19).contains(&b))
                || a >= 240
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_private(IpAddr::V4(v4));
            }
            let seg = v6.segments();
            let embedded = |hi: u16, lo: u16| {
                Ipv4Addr::new((hi >> 8) as u8, hi as u8, (lo >> 8) as u8, lo as u8)
            };
            // NAT64: the IPv4 address in the last 32 bits.
            if seg[0] == 0x64 && seg[1] == 0xff9b && seg[2..6] == [0, 0, 0, 0] {
                return is_private(IpAddr::V4(embedded(seg[6], seg[7])));
            }
            // 6to4: the IPv4 address in bits 16..48.
            if seg[0] == 0x2002 {
                return is_private(IpAddr::V4(embedded(seg[1], seg[2])));
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg[0] & 0xfe00) == 0xfc00
                || (seg[0] & 0xffc0) == 0xfe80
                || (seg[0] & 0xffc0) == 0xfec0
        }
    }
}

/// Refuse a URL that is not `http(s)`, or whose host is a private address
/// written as one (an IP literal, which is connected to without a lookup)
/// or `localhost`. A name is checked by `PublicResolver` as it is resolved
/// for the connection itself.
fn check(url: &Url) -> Result<()> {
    if !matches!(url.scheme(), "http" | "https") {
        bail!("not an http(s) URL: {url}");
    }
    let host = url.host_str().context("check that the URL has a host")?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if host == "localhost" || host.ends_with(".localhost") {
        bail!("a local address: {host}");
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private(ip) {
            bail!("a private address: {host}");
        }
    }
    Ok(())
}

/// The client's resolver: the system's lookup, refusing a name any of whose
/// addresses is private. The addresses checked are the ones connected to,
/// so a name that answers differently the second time (DNS rebinding) is
/// caught.
struct PublicResolver;

impl reqwest::dns::Resolve for PublicResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .with_context(|| format!("look up {host}"))?
                .collect();
            if addrs.is_empty() || addrs.iter().any(|a| is_private(a.ip())) {
                return Err(anyhow::anyhow!("a private address: {host}").into());
            }
            Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// The page at `start`'s preview, within `TOTAL_TIMEOUT` (lookups,
/// redirects, the body and the parse all counted).
pub async fn fetch_preview(start: &str) -> Result<Option<LinkPreview>> {
    tokio::time::timeout(TOTAL_TIMEOUT, fetch_preview_untimed(start))
        .await
        .with_context(|| format!("fetch {start} within {TOTAL_TIMEOUT:?}"))?
}

/// The page at `start`'s preview, or `None` when it has none (not HTML, not
/// found, no tags).
async fn fetch_preview_untimed(start: &str) -> Result<Option<LinkPreview>> {
    // `run()` installs ring for the app; this repeats it for callers that
    // never go through `run()` (the tests). reqwest is built without a
    // crypto provider (see Cargo.toml) and panics building a client when
    // none is installed; an `Err` means one is installed already.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .timeout(TIMEOUT)
        .dns_resolver(PublicResolver)
        // No proxy: through one, the proxy resolves the page's name, out of
        // `PublicResolver`'s reach. TODO: a proxy the user configures, with
        // the check moved to it.
        .no_proxy()
        .build()
        .context("build the HTTP client")?;
    let mut url = Url::parse(start).with_context(|| format!("parse the URL {start}"))?;
    let mut hops = 0;
    let mut response = loop {
        check(&url)?;
        let response = client
            .get(url.clone())
            .header(
                reqwest::header::ACCEPT,
                "text/html,application/xhtml+xml;q=0.9",
            )
            .send()
            .await
            .with_context(|| format!("fetch {url}"))?;
        if response.status().is_redirection() {
            let Some(location) = response.headers().get(reqwest::header::LOCATION) else {
                break response;
            };
            hops += 1;
            if hops > MAX_REDIRECTS {
                bail!("too many redirects from {start}");
            }
            let location = location.to_str().context("read the redirect's location")?;
            url = url
                .join(location)
                .context("resolve the redirect's location")?;
            continue;
        }
        break response;
    };
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let essence = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !response.status().is_success()
        || !matches!(essence.as_str(), "text/html" | "application/xhtml+xml")
    {
        return Ok(None);
    }
    // The first MAX_PAGE_BYTES of the body; the rest is never read.
    let mut bytes: Vec<u8> = Vec::new();
    while bytes.len() < MAX_PAGE_BYTES {
        match response.chunk().await.context("read the page")? {
            Some(chunk) => bytes.extend_from_slice(&chunk),
            None => break,
        }
    }
    bytes.truncate(MAX_PAGE_BYTES);
    let page = response.url().clone();
    // The scan is CPU work: off the async workers.
    tokio::task::spawn_blocking(move || {
        parse_link_preview(&decode_html(&bytes, Some(&content_type)), &page)
    })
    .await
    .context("parse the page")
}

/// The editor's `linkPreview.fetch`: the page's preview, or `null`. A
/// refused or failed fetch is an error, which the editor retries after a
/// short backoff (a real "no preview" it keeps for a day).
#[tauri::command]
pub async fn link_preview(url: String) -> Result<Option<LinkPreview>, String> {
    fetch_preview(&url).await.map_err(|e| format!("{e:#}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_addresses_are_refused() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.0.1",
            "172.16.5.5",
            "169.254.1.1",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "198.18.0.1",
            "198.19.255.255",
            "240.0.0.1",
            "255.255.255.255",
            "64:ff9b::7f00:1",
            "64:ff9b::a00:1",
            "2002:c0a8:101::1",
            "fec0::1",
        ] {
            assert!(
                is_private(ip.parse().expect("a literal address parses")),
                "{ip}"
            );
        }
        for ip in [
            "93.184.216.34",
            "2606:2800:220:1::1",
            "64:ff9b::5db8:d822",
            "2002:5db8:d822::1",
        ] {
            assert!(
                !is_private(ip.parse().expect("a literal address parses")),
                "{ip}"
            );
        }
    }

    /// The resolver refuses a name that resolves to a private address
    /// (`localhost` is in the hosts file: no network needed).
    #[tokio::test]
    async fn the_resolver_refuses_private_names() {
        use reqwest::dns::Resolve;
        use std::str::FromStr;
        let name = reqwest::dns::Name::from_str("localhost").expect("a literal name parses");
        assert!(PublicResolver.resolve(name).await.is_err());
    }

    #[tokio::test]
    async fn local_urls_are_refused_before_any_request() {
        for url in [
            "http://localhost:1420/",
            "http://127.0.0.1/",
            "http://[::1]/",
            "file:///etc/passwd",
            "http://192.168.1.1/admin",
        ] {
            assert!(fetch_preview(url).await.is_err(), "{url}");
        }
    }
}
