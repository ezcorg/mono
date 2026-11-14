// SPDX-License-Identifier: AGPL-3.0-only
//! `ytfilter`: a witmproxy plugin that removes the items a user's icanhaz
//! rubric judges not worth it from YouTube's feeds, by editing the feed
//! data YouTube sends rather than hiding what the page renders.
//!
//! The design is `docs/agent-2026-11-13/youtube.md`. Two layers:
//!
//! * [`feed`]: pure, synchronous, tested natively against the captured
//!   fixtures in `fixtures/`: find the payload in a response, list its
//!   items, remove or mark some, write the response back.
//! * the plugin: [`filter`] (settings, scopes, what is asked about an item,
//!   what is done with a feed), [`store`] (what is kept in local storage,
//!   under which keys), [`review`] (the page listing the last removals) and
//!   [`text`] (escaping what came from YouTube), all pure and tested
//!   natively; and `guest`, compiled only for `wasm32`, the WIT around
//!   them: the manifest, the events, storage and the annotator.
//!
//! For a feed response the plugin looks up what it already decided, asks
//! icanhaz's annotator about the rest within the `deadline-ms` setting,
//! removes (or marks) what the user's policy calls not worth it, and passes
//! everything else, and every error, through: it fails open.

pub mod feed;
pub mod filter;
pub mod review;
pub mod store;
pub mod text;

// The bindings `wit_bindgen::generate!` writes use `mem::forget`.
#[cfg(target_arch = "wasm32")]
#[allow(clippy::mem_forget)]
mod guest;
