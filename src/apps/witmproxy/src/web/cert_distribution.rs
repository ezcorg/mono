// SPDX-License-Identifier: AGPL-3.0-only
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct CertQuery {
    pub format: Option<String>,
    pub download: Option<bool>,
}
