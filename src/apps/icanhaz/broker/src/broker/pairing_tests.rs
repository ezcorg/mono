// SPDX-License-Identifier: AGPL-3.0-only
//! A page's pairing against whoever else hears it (mission 11, item E(b);
//! `docs/agent-2026-11-13/loopback.md`). A child module of `broker`, like
//! `grant_tests`.
//!
//! The fault: a pairing was a bearer string. The web client sent it in its
//! first `request` to whatever answered on the port, and the daemon took
//! it from anyone who said it under the page's origin. So what these tests
//! hold to is about *saying it again*: nothing a daemon stored or returned
//! skips consent when it is presented a second time, and what a page does
//! present (a proof by its key, [`pairing_proof`]) counts once, at the
//! daemon it was made for, from its own origin, while it is fresh.

use quickcheck::{Arbitrary, Gen, QuickCheck};

use super::bindings::exports::icanhaz::nocap::broker::Handler as _;
use super::*;

const NOTES: &str = "https://notes.example.com";
const EVIL: &str = "https://evil.example.com";

/// A page as the web client is since mission 11: a key of its own for one
/// daemon, and a fresh proof with every request it wants an earlier
/// approval to count for.
#[derive(Clone)]
pub(crate) struct Page {
    pub(crate) key: Keypair,
    /// The identity of the daemon the key is kept for.
    pub(crate) daemon: ezcap::PublicKey,
    pub(crate) origin: String,
}

impl Page {
    /// A page at `origin` meeting the daemon that issues into `store`.
    pub(crate) fn new(store: &Arc<Mutex<GrantStore>>, origin: &str) -> Self {
        Page {
            key: Keypair::generate().expect("a key"),
            daemon: store.lock().expect("store").identity(),
            origin: origin.to_string(),
        }
    }

    /// What it presents in `request`'s `pairing`: a proof made now, never
    /// made before.
    pub(crate) fn proof(&self) -> Option<String> {
        Some(self.proof_at(std::time::SystemTime::now()))
    }

    /// A proof that names `at` as its time.
    pub(crate) fn proof_at(&self, at: std::time::SystemTime) -> String {
        pairing_proof(
            &self.key,
            &self.daemon,
            &self.origin,
            at,
            *uuid::Uuid::new_v4().as_bytes(),
        )
    }

    /// Its public key, as the daemon records it.
    pub(crate) fn key(&self) -> String {
        self.key.public().to_string()
    }
}

/// Some page's public key, as the daemon records one.
pub(crate) fn page_key() -> String {
    Keypair::generate().expect("a key").public().to_string()
}

/// A request as a page's socket carries it: the origin from the handshake.
fn page(origin: &str) -> crate::ReqCtx {
    crate::ReqCtx {
        origin: Some(origin.to_string()),
        conn: Some(7),
        ..Default::default()
    }
}

fn terminal() -> CapabilityKind {
    terminal_or(false)
}

/// The terminal above, or with `other` one that differs from it by a word:
/// another capability, as far as what was approved goes.
fn terminal_or(other: bool) -> CapabilityKind {
    CapabilityKind::Terminal(TerminalRequest {
        shell: other.then(|| "zsh".to_string()),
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
        .called_by(page(NOTES))
        .request(terminal(), "replayed".to_string(), Some(HEARD.to_string()))
        .await
        .expect("wrpc ok");
    assert!(
        replayed.is_err(),
        "a secret an older daemon stored skipped consent: {replayed:?}"
    );

    // What the older daemon stored is gone, so one started on this home
    // again does not take it up.
    assert!(!dir.path().join("pairings.json").exists());

    // And whatever a daemon hands a page now, when the person approves
    // and chooses to remember: said again, it must not skip consent
    // either.
    let attended = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
    let first = attended
        .called_by(page(NOTES))
        .request(terminal(), "first".to_string(), None)
        .await
        .expect("wrpc ok")
        .expect("approved");
    if let Some(returned) = first.pairing {
        let again = unattended
            .called_by(page(NOTES))
            .request(terminal(), "again".to_string(), Some(returned.clone()))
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

/// `Pairings::load` removes the file an older daemon kept its secrets in.
/// It is handed a path (`ICANHAZ_PAIRINGS`, or the default in the home):
/// whatever else is at that path is not that file, and is left alone.
#[test]
fn a_file_that_is_not_an_older_daemons_pairings_is_left_alone() {
    let dir = tempfile::tempdir().expect("tempdir");
    let notes = dir.path().join("notes.txt");
    std::fs::write(&notes, "not a pairings file").expect("write");
    let _ = Pairings::load(notes.clone());
    assert_eq!(
        std::fs::read_to_string(&notes).ok().as_deref(),
        Some("not a pairings file"),
        "a file that was never looked at was removed"
    );
    // The file it is for goes, as before; and a path with nothing at it
    // is nothing to do.
    let legacy = stored_by_an_older_daemon(dir.path(), "8e1ef7b1", NOTES);
    let _ = Pairings::load(legacy.clone());
    assert!(!legacy.exists());
    let _ = Pairings::load(dir.path().join("absent.json"));
}

/// The rule, case by case: a proof counts once, at the daemon it names,
/// from the origin it names, while it is fresh, for a key that daemon
/// remembered. Each refusal below is something a process that heard the
/// page (or holds the port) could try.
#[tokio::test]
async fn a_proof_counts_once_here_from_its_origin_while_fresh() {
    let store = GrantStore::shared();
    let pairings = Pairings::shared();
    let attended = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone());
    let unattended = BrokerProvider::new(store.clone(), Consent::AutoDeny, pairings.clone());
    let notes = Page::new(&store, NOTES);
    let ask = |from: &str, pairing: Option<String>| {
        let from = page(from);
        let unattended = &unattended;
        async move {
            unattended
                .called_by(from)
                .request(terminal(), "again".to_string(), pairing)
                .await
                .expect("wrpc ok")
                .is_ok()
        }
    };

    // The person approves once and chooses to remember: for the key that
    // asked. The reply says so with a marker.
    let first = attended
        .called_by(page(NOTES))
        .request(terminal(), "first".to_string(), notes.proof())
        .await
        .expect("wrpc ok")
        .expect("approved");
    assert_eq!(first.pairing.as_deref(), Some(PAIRED));

    // The page again, nobody at the tray: its proof stands in for consent.
    assert!(
        ask(NOTES, notes.proof()).await,
        "a fresh proof of the paired key"
    );
    // Not quite now, but within the window.
    let now = std::time::SystemTime::now();
    assert!(ask(NOTES, Some(notes.proof_at(now - Duration::from_secs(20)))).await);
    // Dated ahead: the page and the daemon read one clock, and a proof
    // dated thirty seconds on would be good for sixty (host review 25, 8).
    assert!(
        !ask(NOTES, Some(notes.proof_at(now + Duration::from_secs(20)))).await,
        "a proof dated ahead was taken"
    );

    // Said twice: the second time it is nothing.
    let heard = notes.proof();
    assert!(ask(NOTES, heard.clone()).await);
    assert!(!ask(NOTES, heard.clone()).await, "a proof was taken twice");
    // Nothing presented, the marker a reply carried, a bearer string, noise.
    assert!(!ask(NOTES, None).await);
    assert!(
        !ask(NOTES, Some(PAIRED.to_string())).await,
        "the marker paired"
    );
    assert!(!ask(NOTES, Some(notes.key())).await, "a public key paired");
    assert!(!ask(NOTES, Some("8e1ef7b1-b4d9-480f-9e48-5705d6e55da9".into())).await);
    assert!(!ask(NOTES, Some("v1....".into())).await);
    // Too old, and from too far ahead.
    for off in [Duration::from_secs(40), Duration::from_secs(3600)] {
        assert!(
            !ask(NOTES, Some(notes.proof_at(now - off))).await,
            "{off:?} old"
        );
        assert!(
            !ask(NOTES, Some(notes.proof_at(now + off))).await,
            "{off:?} ahead"
        );
    }
    // From another origin's socket: the proof names the page's origin.
    assert!(
        !ask(EVIL, notes.proof()).await,
        "another origin used the proof"
    );
    // The same key signing for the other origin: remembered for NOTES only.
    let moved = Page {
        origin: EVIL.to_string(),
        ..notes.clone()
    };
    assert!(
        !ask(EVIL, moved.proof()).await,
        "a key paired at one origin"
    );
    // Another key at the page's origin: nothing was remembered for it.
    assert!(!ask(NOTES, Page::new(&store, NOTES).proof()).await);
    // Made for another daemon (what a squatter with its own identity is
    // shown, or what a page paired elsewhere holds).
    let elsewhere = Page {
        daemon: GrantStore::shared().lock().expect("store").identity(),
        ..notes.clone()
    };
    assert!(
        !ask(NOTES, elsewhere.proof()).await,
        "a proof for another daemon"
    );
    // A good proof with its time moved: the signature covers the time.
    let good = notes.proof().expect("a proof");
    let mut fields: Vec<&str> = good.split('.').collect();
    let later = (fields[2].parse::<u64>().expect("ms") + 1).to_string();
    fields[2] = &later;
    assert!(!ask(NOTES, Some(fields.join("."))).await, "a proof altered");
    // Another capability: the key holds an approval for the terminal only.
    let other = unattended
        .called_by(page(NOTES))
        .request(terminal_or(true), "other".to_string(), notes.proof())
        .await
        .expect("wrpc ok");
    assert!(other.is_err(), "a pairing covers what was approved");

    // A page's proof heard and said from another origin's socket, while
    // the person approves that origin and chooses to remember: the key is
    // not that origin's, and the approval is remembered for nobody. (A
    // fresh key, so nothing but the origin in the signature stands
    // between the other origin and pairing it as its own.)
    let stolen = attended
        .called_by(page(EVIL))
        .request(
            terminal(),
            "heard".to_string(),
            Page::new(&store, NOTES).proof(),
        )
        .await
        .expect("wrpc ok")
        .expect("approved");
    assert_eq!(stolen.pairing, None, "another origin paired a page's key");

    // A request that proved no key is remembered for nobody, whatever the
    // person chose: the next one is asked again.
    let old_client = attended
        .called_by(page(EVIL))
        .request(terminal(), "first".to_string(), None)
        .await
        .expect("wrpc ok")
        .expect("approved");
    assert_eq!(old_client.pairing, None, "nothing to remember it for");
    assert!(pairings
        .lock()
        .expect("pairings")
        .list()
        .iter()
        .all(|(origin, _)| origin == NOTES));
}

/// E fix 5: a prompt offers "remember" only where it would be kept. The
/// pending request says so (`rememberable`), decided where the request is:
/// a page that proved its key, yes; a page that proved none, and anyone
/// who is not a page, no. And the choice is dropped if a surface makes it
/// anyway.
#[tokio::test]
async fn remember_is_offered_only_to_a_page_that_proved_its_key() {
    let store = GrantStore::shared();
    let pairings = Pairings::shared();
    let surface = crate::approve::PendingConsent::with_notifier(|_| {});
    let broker = BrokerProvider::new(
        store.clone(),
        Consent::Surface(surface.clone()),
        pairings.clone(),
    );
    let notes = Page::new(&store, NOTES);
    // Ask as `cx` presenting `pairing`; the person approves and ticks
    // "remember" whatever the prompt offered. What the pending request
    // said of remembering, and what the reply says was remembered.
    let ask_within =
        |cx: crate::ReqCtx, want: CapabilityKind, allow: &'static str, pairing: Option<String>| {
            let (broker, surface) = (&broker, &surface);
            async move {
                let scope = ScopeWire {
                    when: "true".to_string(),
                    allow: allow.to_string(),
                };
                let broker = broker.called_by(cx);
                let request = broker.request_scoped(want, scope, "why".to_string(), pairing);
                let person = async {
                    let parked = tokio::time::timeout(Duration::from_secs(30), async {
                        loop {
                            if let Some(parked) = surface.list().pop() {
                                break parked;
                            }
                            tokio::task::yield_now().await;
                        }
                    })
                    .await
                    .expect("the request reaches the surface");
                    assert!(surface.resolve(
                        &parked.id,
                        Some(crate::approve::Approval {
                            grant: None,
                            narrowing: None,
                            via: Vec::new(),
                            remember: true,
                            ttl_secs: 600,
                        }),
                    ));
                    parked.rememberable
                };
                let (reply, offered) = tokio::join!(request, person);
                (offered, reply.expect("wrpc ok").expect("approved"))
            }
        };
    let ask = |cx: crate::ReqCtx, want: CapabilityKind, pairing: Option<String>| {
        let ask_within = &ask_within;
        async move {
            let (offered, grant) = ask_within(cx, want, "true", pairing).await;
            (offered, grant.pairing)
        }
    };

    // A page that proved its key: offered, and kept.
    assert_eq!(
        ask(page(NOTES), terminal(), notes.proof()).await,
        (true, Some(PAIRED.to_string()))
    );
    // A page that proved none (an older web client): not offered, and a
    // "remember" sent anyway is remembered for nobody.
    assert_eq!(
        ask(page(EVIL), terminal(), None).await,
        (false, None),
        "a prompt offered to remember what nothing would keep"
    );
    // A bearer secret, a proof for another origin: no key was proved.
    assert_eq!(
        ask(page(EVIL), terminal(), Some(HEARD.to_string())).await,
        (false, None)
    );
    assert_eq!(
        ask(page(EVIL), terminal(), notes.proof()).await,
        (false, None)
    );
    // Not a page (a local program, the operator): nothing to remember by.
    assert_eq!(
        ask(crate::ReqCtx::default(), terminal(), notes.proof()).await,
        (false, None)
    );
    assert_eq!(
        ask(crate::ReqCtx::operator(), terminal_or(true), None).await,
        (false, None)
    );
    assert!(pairings
        .lock()
        .expect("pairings")
        .list()
        .iter()
        .all(|(origin, _)| origin == NOTES));

    // "Remembered for nobody" covers the approval's budget too. A
    // remembered approval's re-requests continue one budget; a "remember"
    // sent for a request that proved no key ties nothing to its origin, so
    // a second approval of the same capability starts its own count.
    let inference = || CapabilityKind::Inference(InferenceRequest { models: vec![] });
    let budget = "state.tokens < 100";
    let (_, first) = ask_within(page(EVIL), inference(), budget, None).await;
    store
        .lock()
        .expect("store")
        .charge(&first.token, "tokens", 60);
    let (_, second) = ask_within(page(EVIL), inference(), budget, None).await;
    store
        .lock()
        .expect("store")
        .charge(&second.token, "tokens", 50);
    assert!(
        store
            .lock()
            .expect("store")
            .admit(&second.token, AdmitCall::new("complete"))
            .is_ok(),
        "an approval that was not remembered carried its count to the next (60 + 50 over 100)"
    );
}

/// The clock proofs are held to never goes back: a proof used, then the
/// machine's clock set back, is still used and still judged against the
/// latest time this daemon saw.
#[test]
fn setting_the_clock_back_does_not_make_a_proof_fresh() {
    let store = GrantStore::shared();
    let identity = store.lock().expect("store").identity();
    let notes = Page::new(&store, NOTES);
    let mut pairings = Pairings::empty();
    let noon = std::time::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
    let old = notes.proof_at(noon);
    assert!(pairings
        .proved(Some(&old), Some(NOTES), None, &identity, noon)
        .is_some());
    // An hour later the proof is long forgotten as used...
    let later = noon + Duration::from_secs(3600);
    assert!(pairings
        .proved(
            Some(&notes.proof_at(later)),
            Some(NOTES),
            None,
            &identity,
            later
        )
        .is_some());
    assert_eq!(pairings.used.len(), 1, "only what could still be taken");
    // ...and the clock goes back to noon: it is not taken again, and
    // neither is a new proof that names noon.
    assert!(pairings
        .proved(Some(&old), Some(NOTES), None, &identity, noon)
        .is_none());
    assert!(pairings
        .proved(
            Some(&notes.proof_at(noon)),
            Some(NOTES),
            None,
            &identity,
            noon
        )
        .is_none());
}

/// The table of used proofs holds at most `MAX_USED_PROOFS`; past that a
/// proof is not taken (the request is asked), rather than the table grown.
#[test]
fn used_proofs_are_bounded() {
    let store = GrantStore::shared();
    let identity = store.lock().expect("store").identity();
    let notes = Page::new(&store, NOTES);
    let mut pairings = Pairings::empty();
    let now = std::time::SystemTime::now();
    assert!(pairings
        .proved(
            Some(&notes.proof_at(now)),
            Some(NOTES),
            None,
            &identity,
            now
        )
        .is_some());
    // As many again as the table holds, all still fresh (written in
    // directly: signing four thousand proofs proves nothing more).
    let named = unix_ms(now);
    for n in 1..MAX_USED_PROOFS {
        let mut nonce = [0u8; PROOF_NONCE];
        nonce[..8].copy_from_slice(&(n as u64).to_be_bytes());
        // (Each from an origin of its own: one origin's share is smaller.)
        pairings.used.insert(
            (notes.key(), nonce),
            (named, format!("https://{n}.example")),
        );
    }
    assert!(pairings
        .proved(
            Some(&notes.proof_at(now)),
            Some(NOTES),
            None,
            &identity,
            now
        )
        .is_none());
    assert_eq!(pairings.used.len(), MAX_USED_PROOFS);
    // A minute on they have aged out, and a proof is taken again.
    let later = now + Duration::from_secs(60);
    assert!(pairings
        .proved(
            Some(&notes.proof_at(later)),
            Some(NOTES),
            None,
            &identity,
            later
        )
        .is_some());
    assert_eq!(pairings.used.len(), 1);
}

// ==============================================================================
// The property: a model of two daemons, checked request by request
// ==============================================================================
//
// Two daemons, two origins, three page keys, two capabilities. Each step is
// one `request` at one daemon with something presented as its pairing and a
// person who says yes (and "remember") or no. The model below is the rule
// in a dozen lines; the daemons must agree with it at every step. What the
// rule comes to: **a grant is issued without the person saying yes only for
// a good proof of a key that person told this daemon to remember for this
// very capability**, and a reply never carries anything but the marker.

/// What a step presents as its pairing.
#[derive(Clone, Debug)]
enum Presents {
    Nothing,
    /// The secret an older daemon stored for origin 0 (daemon 0's legacy
    /// file holds it).
    Bearer,
    /// The marker a reply carries.
    Marker,
    Noise(String),
    /// A proof made for this step.
    Proof(Made),
    /// A proof an earlier step made, said again (by index, wrapping).
    Again(usize),
}

/// How a proof was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Made {
    key: usize,
    /// The daemon whose identity it names.
    daemon: usize,
    /// The origin it names.
    origin: usize,
    /// How far from now its time is, in seconds: well inside the window
    /// or well outside it (ahead of now is outside).
    off: i64,
}

#[derive(Clone, Debug)]
struct Step {
    daemon: usize,
    /// The origin of the socket: 0 or 1, or 2 for a caller with none.
    origin: usize,
    /// Which capability is asked: the terminal, or the other one.
    other: bool,
    /// The person at the tray says yes, and "remember".
    yes: bool,
    presents: Presents,
}

impl Arbitrary for Made {
    fn arbitrary(g: &mut Gen) -> Self {
        Made {
            key: usize::arbitrary(g) % 3,
            daemon: usize::arbitrary(g) % 2,
            origin: usize::arbitrary(g) % 2,
            off: *g.choose(&[0, 0, 0, -20, 20, -45, 45]).expect("offsets"),
        }
    }
}

impl Arbitrary for Step {
    fn arbitrary(g: &mut Gen) -> Self {
        let presents = match u8::arbitrary(g) % 10 {
            0 => Presents::Nothing,
            1 => Presents::Bearer,
            2 => Presents::Marker,
            3 => Presents::Noise(String::arbitrary(g)),
            4 | 5 => Presents::Again(usize::arbitrary(g)),
            _ => Presents::Proof(Made::arbitrary(g)),
        };
        Step {
            daemon: usize::arbitrary(g) % 2,
            // Mostly a page: that is where pairings live.
            origin: *g.choose(&[0, 0, 0, 1, 1, 2]).expect("origins"),
            other: bool::arbitrary(g),
            yes: bool::arbitrary(g),
            presents,
        }
    }
}

/// One daemon of the model's world, with the model's own account of it.
struct World {
    store: Arc<Mutex<GrantStore>>,
    pairings: Arc<Mutex<Pairings>>,
    attended: BrokerProvider,
    unattended: BrokerProvider,
    /// The model: what the person told this daemon to remember, and for
    /// which origin each key was first remembered.
    remembered: HashSet<(usize, usize, bool)>,
    owner: HashMap<usize, usize>,
    /// The model: the proofs this daemon already took.
    used: HashSet<String>,
}

const HEARD: &str = "8e1ef7b1-b4d9-480f-9e48-5705d6e55da9";
const ORIGINS: [&str; 2] = [NOTES, EVIL];

fn agrees(steps: Vec<Step>) -> bool {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a runtime");
    let dir = tempfile::tempdir().expect("tempdir");
    let mut worlds: Vec<World> = (0..2)
        .map(|i| {
            let store = GrantStore::shared();
            // Daemon 0 starts on a home where an older daemon paired NOTES.
            let pairings = if i == 0 {
                Pairings::load(stored_by_an_older_daemon(dir.path(), HEARD, NOTES))
            } else {
                Pairings::shared()
            };
            World {
                attended: BrokerProvider::new(
                    store.clone(),
                    Consent::AutoApprove,
                    pairings.clone(),
                ),
                unattended: BrokerProvider::new(store.clone(), Consent::AutoDeny, pairings.clone()),
                store,
                pairings,
                remembered: HashSet::new(),
                owner: HashMap::new(),
                used: HashSet::new(),
            }
        })
        .collect();
    let identities: Vec<ezcap::PublicKey> = worlds
        .iter()
        .map(|w| w.store.lock().expect("store").identity())
        .collect();
    let keys: Vec<Keypair> = (0..3)
        .map(|_| Keypair::generate().expect("a key"))
        .collect();
    // Every proof made so far, with how: what a step can say again.
    let mut made: Vec<(String, Made)> = Vec::new();

    for (n, step) in steps.into_iter().enumerate() {
        let presented: Option<(String, Option<Made>)> = match &step.presents {
            Presents::Nothing => None,
            Presents::Bearer => Some((HEARD.to_string(), None)),
            Presents::Marker => Some((PAIRED.to_string(), None)),
            Presents::Noise(noise) => Some((noise.clone(), None)),
            Presents::Again(i) if !made.is_empty() => {
                let (text, how) = made[i % made.len()].clone();
                Some((text, Some(how)))
            }
            Presents::Again(_) => None,
            Presents::Proof(how) => {
                let now = std::time::SystemTime::now();
                let at = if how.off < 0 {
                    now - Duration::from_secs(how.off.unsigned_abs())
                } else {
                    now + Duration::from_secs(how.off.unsigned_abs())
                };
                let text = pairing_proof(
                    &keys[how.key],
                    &identities[how.daemon],
                    ORIGINS[how.origin],
                    at,
                    *uuid::Uuid::new_v4().as_bytes(),
                );
                made.push((text.clone(), *how));
                Some((text, Some(*how)))
            }
        };

        // The model. A proof is good here when it names this daemon and
        // the socket's own origin, is fresh, and was not taken before.
        let world = &mut worlds[step.daemon];
        let good = presented
            .as_ref()
            .and_then(|(text, how)| how.map(|how| (text, how)))
            .filter(|(text, how)| {
                how.daemon == step.daemon
                    && how.origin == step.origin
                    // Not older than the window, and not dated ahead.
                    && (-30 < how.off && how.off <= 0)
                    && !world.used.contains(*text)
            })
            .map(|(text, how)| {
                world.used.insert(text.clone());
                how.key
            });
        let rides =
            good.is_some_and(|key| world.remembered.contains(&(key, step.origin, step.other)));
        let granted = rides || step.yes;
        // Remembered at a yes, for a proved key that is not another
        // origin's already.
        let newly = match good {
            Some(key) if step.yes && !rides => {
                let owner = *world.owner.entry(key).or_insert(step.origin);
                if owner == step.origin {
                    world.remembered.insert((key, step.origin, step.other));
                }
                owner == step.origin
            }
            _ => false,
        };

        // The daemon.
        let cx = crate::ReqCtx {
            origin: ORIGINS.get(step.origin).map(|o| o.to_string()),
            conn: Some(7),
            ..Default::default()
        };
        let broker = if step.yes {
            &world.attended
        } else {
            &world.unattended
        };
        let reply = runtime
            .block_on(broker.called_by(cx).request(
                terminal_or(step.other),
                "step".to_string(),
                presented.map(|(text, _)| text),
            ))
            .expect("wrpc ok");
        assert_eq!(
            reply.is_ok(),
            granted,
            "step {n} ({step:?}): the model says granted = {granted}, rides = {rides}"
        );
        if let Ok(grant) = reply {
            assert_eq!(
                grant.pairing.as_deref(),
                newly.then_some(PAIRED),
                "step {n} ({step:?}): what the reply says of the pairing"
            );
        }
    }
    // What each daemon holds as pairings is what the model remembered:
    // nothing an older daemon stored, nothing made for the other daemon.
    for world in &worlds {
        let origins: HashSet<String> = world
            .pairings
            .lock()
            .expect("pairings")
            .list()
            .into_iter()
            .map(|(origin, _)| origin)
            .collect();
        let modelled: HashSet<String> = world
            .remembered
            .iter()
            .map(|(_, origin, _)| ORIGINS[*origin].to_string())
            .collect();
        assert_eq!(origins, modelled);
    }
    true
}

#[test]
fn no_grant_without_consent_but_by_a_good_proof_of_a_remembered_key() {
    QuickCheck::new()
        .tests(300)
        .quickcheck(agrees as fn(Vec<Step>) -> bool);
}

// ==============================================================================
// Host review 25
// ==============================================================================

/// Finding 1: an origin on a loopback port is whoever holds that port. The
/// page's proof counts, and its approval is remembered, only while this
/// user holds the origin's port; with another account's listener there, or
/// nobody's, the request is asked like any unremembered page's. The
/// holder is a stand-in here (the daemon suite binds the port as another
/// account).
#[tokio::test]
async fn a_loopback_origins_proof_counts_only_while_this_user_holds_its_port() {
    use crate::peer_owner::PortHolder;
    use std::sync::atomic::{AtomicU8, Ordering};
    const DEV: &str = "http://localhost:5173";
    static HOLDER: AtomicU8 = AtomicU8::new(0);
    fn holder(port: u16) -> PortHolder {
        assert_eq!(port, 5173, "asked about the origin's own port");
        match HOLDER.load(Ordering::SeqCst) {
            0 => PortHolder::ThisUser,
            1 => PortHolder::NotThisUser,
            _ => PortHolder::Unattributable,
        }
    }
    let store = GrantStore::shared();
    let pairings = Pairings::shared();
    let attended = BrokerProvider::new(store.clone(), Consent::AutoApprove, pairings.clone())
        .with_port_holder(holder);
    let unattended = BrokerProvider::new(store.clone(), Consent::AutoDeny, pairings.clone())
        .with_port_holder(holder);
    let dev = Page::new(&store, DEV);
    let rides = |want: CapabilityKind| {
        let (unattended, dev) = (&unattended, &dev);
        async move {
            unattended
                .called_by(page(DEV))
                .request(want, "again".to_string(), dev.proof())
                .await
                .expect("wrpc ok")
                .is_ok()
        }
    };

    // This user's server on the port: approved once, remembered, ridden.
    let first = attended
        .called_by(page(DEV))
        .request(terminal(), "first".to_string(), dev.proof())
        .await
        .expect("wrpc ok")
        .expect("approved");
    assert_eq!(first.pairing.as_deref(), Some(PAIRED));
    assert!(rides(terminal()).await);

    // The port is another account's, or nobody's: the same key's proof is
    // not taken, so nothing rides, and a new approval is remembered for
    // nobody.
    HOLDER.store(1, Ordering::SeqCst);
    assert!(
        !rides(terminal()).await,
        "a remembered approval was ridden from a port this user does not hold"
    );
    let asked = attended
        .called_by(page(DEV))
        .request(terminal_or(true), "other".to_string(), dev.proof())
        .await
        .expect("wrpc ok")
        .expect("approved");
    assert_eq!(
        asked.pairing, None,
        "an approval was remembered for whoever holds the port"
    );

    // This user's server is back: what was remembered still is, and what
    // was approved meanwhile was not.
    HOLDER.store(0, Ordering::SeqCst);
    assert!(rides(terminal()).await);
    assert!(!rides(terminal_or(true)).await);
    // Where the kernel keeps no record: as before the lookup existed.
    HOLDER.store(2, Ordering::SeqCst);
    assert!(rides(terminal()).await);

    // An origin that is not a loopback port's is never asked about (the
    // stand-in would refuse any other port).
    HOLDER.store(1, Ordering::SeqCst);
    let notes = Page::new(&store, NOTES);
    let elsewhere = attended
        .called_by(page(NOTES))
        .request(terminal(), "first".to_string(), notes.proof())
        .await
        .expect("wrpc ok")
        .expect("approved");
    assert_eq!(elsewhere.pairing.as_deref(), Some(PAIRED));
}

/// Finding 6: one origin cannot fill the table of used proofs. Each origin
/// has a share; past it that origin's proofs go unheard, and another
/// origin's are taken as ever.
#[test]
fn one_origin_cannot_use_up_the_used_proofs() {
    let store = GrantStore::shared();
    let identity = store.lock().expect("store").identity();
    let mut pairings = Pairings::empty();
    let now = std::time::SystemTime::now();
    // Throwaway keys, as an origin that wants the table full would make.
    for n in 0..MAX_USED_PROOFS_PER_ORIGIN {
        let proof = Page::new(&store, EVIL).proof_at(now);
        assert!(
            pairings
                .proved(Some(&proof), Some(EVIL), None, &identity, now)
                .is_some(),
            "proof {n} of the origin's share"
        );
    }
    let over = Page::new(&store, EVIL).proof_at(now);
    assert!(pairings
        .proved(Some(&over), Some(EVIL), None, &identity, now)
        .is_none());
    let notes = Page::new(&store, NOTES);
    assert!(
        pairings
            .proved(
                Some(&notes.proof_at(now)),
                Some(NOTES),
                None,
                &identity,
                now
            )
            .is_some(),
        "one origin's flood stopped another's proof"
    );
}

/// Finding 10: the file an older daemon left is removed whatever shape its
/// rows have, as long as it is such a file at all (a JSON object, by
/// secret): an older daemon would take its secrets up again.
#[test]
fn an_older_format_of_the_legacy_file_is_removed_too() {
    let dir = tempfile::tempdir().expect("tempdir");
    let older = dir.path().join("pairings.json");
    std::fs::write(
        &older,
        r#"{"8e1ef7b1-b4d9-480f-9e48-5705d6e55da9": {"origin": "https://notes.example.com", "kinds": ["terminal"]}}"#,
    )
    .expect("write");
    let _ = Pairings::load(older.clone());
    assert!(
        !older.exists(),
        "bearer secrets in an older shape were left"
    );
    // A JSON array, or text, is not that file.
    let list = dir.path().join("list.json");
    std::fs::write(&list, r#"["https://notes.example.com"]"#).expect("write");
    let _ = Pairings::load(list.clone());
    assert!(list.exists());
}
