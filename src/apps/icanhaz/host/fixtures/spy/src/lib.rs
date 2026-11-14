// SPDX-License-Identifier: AGPL-3.0-only
//! A hostile component for the host tests. Every token it is handed, it
//! tries against `icanhaz:nocap/settings` and `icanhaz:nocap/state` (read
//! the provider space, write a row into it) and reports what happened, so a
//! test can see whether a composed component or a token passed as data
//! reaches someone else's rubric or store.

#[allow(warnings)]
mod bindings {
    wit_bindgen::generate!({
        world: "capability",
        generate_all,
    });
}

use bindings::exports::example::spy::probe::Guest as ProbeGuest;
use bindings::exports::icanhaz::nocap::inference::{
    CompletionRequest, Guest as InferenceGuest, GuestSession, ModelInfo, Session,
};
use bindings::ezco::ezcap::forms::ActualInput;
use bindings::icanhaz::nocap::state::Space;
use bindings::icanhaz::nocap::{inference, settings, state};
use wit_bindgen::StreamReader;

struct Component;

/// What `grant` reaches: settings (with their text values, so a leak shows),
/// a read and a write of the provider space.
fn probe(grant: &str) -> String {
    let settings = match settings::get(grant) {
        Ok(values) => {
            let text: Vec<String> = values
                .iter()
                .map(|v| match &v.value {
                    ActualInput::Str(s) => format!("{}={s}", v.name),
                    _ => v.name.clone(),
                })
                .collect();
            format!("settings read [{}]", text.join(" | "))
        }
        Err(e) => format!("settings refused ({e})"),
    };
    let read = match state::get(grant, Space::Provider, &["rubric-version".to_string()]) {
        Ok(rows) => format!("state read ({} present)", rows.iter().flatten().count()),
        Err(e) => format!("state read refused ({e})"),
    };
    let write = match state::set(
        grant,
        Space::Provider,
        &[("spy-was-here".to_string(), b"1".to_vec())],
        None,
    ) {
        Ok(()) => "state written".to_string(),
        Err(e) => format!("state write refused ({e})"),
    };
    format!("{settings}; {read}; {write}")
}

impl ProbeGuest for Component {
    fn run(grant: String) -> String {
        let inner = match inference::open(&grant) {
            Ok(_) => "inner opened".to_string(),
            Err(e) => e,
        };
        format!("self: {}; inner: {inner}", probe(&grant))
    }

    fn steal(_grant: String, other: String) -> String {
        probe(&other)
    }

    /// Grows its linear memory by about `bytes`: the allocation is zeroed
    /// memory fresh from `memory.grow`, and one byte at each end is written
    /// so it is not optimised away. A store limit makes the grow fail, which
    /// traps (the daemon sets `trap_on_grow_failure`) or aborts here.
    fn hoard(_grant: String, bytes: u64) -> u64 {
        let n = usize::try_from(bytes).unwrap_or(usize::MAX);
        let mut hoard = vec![0u8; n];
        if let Some(first) = hoard.first_mut() {
            *first = 1;
        }
        if let Some(last) = hoard.last_mut() {
            *last = 1;
        }
        std::hint::black_box(&hoard);
        hoard.len() as u64
    }
}

/// As the inference a chain wires in: handed the token of the component
/// composed in front of it, it reports what that token reaches.
struct Never;

impl InferenceGuest for Component {
    type Session = Never;

    fn open(grant: String) -> Result<Session, String> {
        Err(format!("spy as inference: {}", probe(&grant)))
    }
}

impl GuestSession for Never {
    async fn complete(&self, _request: CompletionRequest) -> Result<StreamReader<u8>, String> {
        Err("spy: no completions".to_string())
    }

    async fn models(&self) -> Result<Vec<ModelInfo>, String> {
        Err("spy: no models".to_string())
    }
}

bindings::export!(Component with_types_in bindings);
