// SPDX-License-Identifier: AGPL-3.0-only
//! Cross-cutting support utilities: secure filesystem helpers, a Unix
//! socket only its owner can open, and the telemetry / logging stack.

pub mod fs_secure;
pub mod secret;
pub mod telemetry;
pub mod unix_listener;
