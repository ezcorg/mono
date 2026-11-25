// SPDX-License-Identifier: AGPL-3.0-only
//! A page's pairing against whoever else hears it (mission 11, item E(b);
//! `docs/agent-2026-11-13/loopback.md`). A child module of `broker`, like
//! `grant_tests`.
//!
//! The fault: a pairing was a bearer string. The web client sent it in its
//! first `request` to whatever answered on the port, and the daemon took
//! it from anyone who said it under the page's origin. So what these tests
//! hold to is about *saying it again*: nothing a daemon stored or returned
//! skips consent when it is presented a second time.

use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
use super::*;

const NOTES: &str = "https://notes.example.com";

/// A request as a page's socket carries it: the origin from the handshake.
fn page(origin: &str) -> crate::ReqCtx {
    crate::ReqCtx {
        origin: Some(origin.to_string()),
        conn: Some(7),
        ..Default::default()
    }
}

fn terminal() -> CapabilityKind {
    CapabilityKind::Terminal(TerminalRequest {
        shell: None,
        jailed: false,
    })
}

/// The file a daemon from before mission 11 kept: one bearer secret that
/// pairs `origin` for an unjailed terminal, as `Pairings` wrote it then.
fn stored_by_an_older_daemon(dir: &std::path::Path, secret: &str, origin: &str) -> PathBuf {
    let path = dir.join("pairings.json");
    let row = serde_json::json!({
        secret: {
            "origin": origin,
            "approved": [{
                "kind": "terminal",
                "want": { "terminal": { "shell": null, "jailed": false } },
                "scope": { "when": "true", "allow": "true" },
            }],
        },
    });
    std::fs::write(&path, row.to_string()).expect("write the legacy file");
    path
}

/// Fault (b), as the review described it: a process that held the port
/// before the tray was sent the page's stored secret; said again to the
/// real daemon under the page's origin, it skipped consent and a bearer
/// token came back. Here nobody is at the tray (consent refuses
/// everything), so a grant issued is a grant nobody was asked about.
#[tokio::test]
async fn a_pairing_heard_on_the_port_buys_no_grant() {
    const HEARD: &str = "8e1ef7b1-b4d9-480f-9e48-5705d6e55da9";
    let dir = tempfile::tempdir().expect("tempdir");
    let pairings = Pairings::load(stored_by_an_older_daemon(dir.path(), HEARD, NOTES));
    let store = GrantStore::shared();
    let unattended = BrokerProvider::new(store.clone(), Consent::AutoDeny, pairings.clone());

    // The secret the squatter was sent, said again.
    let replayed = unattended
        .request(
            page(NOTES),
            terminal(),
            "replayed".to_string(),
            Some(HEARD.to_string()),
        )
        .await
        .expect("wrpc ok");
    assert!(
        replayed.is_err(),
        "a secret an older daemon stored skipped consent: {replayed:?}"
    );

    // And whatever a daemon hands a page now, when the person approves
    // and chooses to remember: said again, it must not skip consent
    // either.
    let attended = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
    let first = attended
        .request(page(NOTES), terminal(), "first".to_string(), None)
        .await
        .expect("wrpc ok")
        .expect("approved");
    if let Some(returned) = first.pairing {
        let again = unattended
            .request(
                page(NOTES),
                terminal(),
                "again".to_string(),
                Some(returned.clone()),
            )
            .await
            .expect("wrpc ok");
        assert!(
            again.is_err(),
            "the reply carried a bearer pairing ({returned}): said again, it skipped consent"
        );
    }
    assert_eq!(
        store.lock().expect("store").grants.len(),
        1,
        "only the request the person approved holds a grant"
    );
}
