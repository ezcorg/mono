// SPDX-License-Identifier: AGPL-3.0-only
//! `ytfilter`: a witmproxy plugin that removes the items a user's icanhaz
//! rubric judges not worth it from YouTube's feeds, by editing the feed
//! data YouTube sends rather than hiding what the page renders.
//!
//! The design is `docs/agent-2026-11-13/youtube.md`. This crate has two
//! layers; so far it holds the first:
//!
//! * [`feed`]: pure, synchronous, tested natively against the captured
//!   fixtures in `fixtures/`: find the payload in a response, list its
//!   items, remove or mark some, write the response back.
//!
//! The plugin glue (WIT bindings, the manifest, annotation, storage) is a
//! later part and will live beside it, compiled only for `wasm32-wasip2`.

pub mod feed;
