// SPDX-License-Identifier: AGPL-3.0-only
//! The daemon's durable store: an encrypted SQLite file (`ezdb`) keyed from the
//! OS keychain, or a `0600` key file beside it where there is no keychain.
//!
//! Two generic tables serve every capability, so no capability owns a table:
//! [`Store::configuration`] / [`Store::set_configuration`] hold declared
//! configuration (typed by a `forms` schema, the analogue of witmproxy's
//! plugin configuration), and [`Store::state_get`] / [`Store::state_set`] /
//! [`Store::state_add`] are a per-owner key/value store, the host-side
//! analogue of a plugin's local-storage. Pairings and hosts still live in
//! their JSON files and move here with M3's durable grants.

use std::path::{Path, PathBuf};

use anyhow::{Context as _, Result};
use sqlx::Row as _;

static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

#[derive(Clone)]
pub struct Store {
    db: ezdb::Db,
}

impl Store {
    /// The default location: `$ICANHAZ_DB`, else `~/.icanhaz/icanhaz.db`.
    pub fn default_path() -> PathBuf {
        std::env::var("ICANHAZ_DB")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".to_string()))
                    .join(".icanhaz")
                    .join("icanhaz.db")
            })
    }

    /// Open (creating and migrating if needed) the store at `path`. The key is
    /// `$ICANHAZ_DB_KEY` when set (tests, headless boxes), else the machine's
    /// keychain, else a `0600` key file beside the database.
    pub async fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
        }
        let source = match std::env::var("ICANHAZ_DB_KEY") {
            Ok(key) if !key.is_empty() => ezdb::KeySource::Provided(ezdb::Key::from(key)),
            _ => ezdb::KeySource::default_for("icanhaz", dir),
        };
        Self::open_with(path, &source).await
    }

    pub async fn open_with(path: impl AsRef<Path>, source: &ezdb::KeySource) -> Result<Self> {
        let db = ezdb::Db::open(path, source).await?;
        db.migrate_with(&MIGRATOR).await?;
        Ok(Self { db })
    }

    // --- declared configuration -------------------------------------------

    /// Every `(name, value)` configured for `owner`; `value` is a
    /// `forms.actual-input` as JSON.
    pub async fn configuration(&self, owner: &str) -> Result<Vec<(String, serde_json::Value)>> {
        let rows =
            sqlx::query("SELECT name, value FROM configuration WHERE owner = ? ORDER BY name")
                .bind(owner)
                .fetch_all(&self.db.pool)
                .await?;
        rows.into_iter()
            .map(|row| {
                let name: String = row.try_get("name")?;
                let value: String = row.try_get("value")?;
                Ok((name, serde_json::from_str(&value)?))
            })
            .collect()
    }

    /// Owners whose name starts with `prefix` (e.g. `inference/`), so a
    /// capability can enumerate its configured instances.
    pub async fn owners(&self, prefix: &str) -> Result<Vec<String>> {
        // An exact, case-sensitive prefix match. `LIKE` would need an
        // `ESCAPE` clause for `%` and `_` (a plugin id such as
        // `witmproxy/@ezco/no_shorts/` has one) and folds ASCII case.
        let rows = sqlx::query(
            "SELECT DISTINCT owner FROM configuration WHERE substr(owner, 1, length(?1)) = ?1 ORDER BY owner",
        )
        .bind(prefix)
        .fetch_all(&self.db.pool)
        .await?;
        rows.into_iter().map(|r| Ok(r.try_get("owner")?)).collect()
    }

    pub async fn set_configuration(
        &self,
        owner: &str,
        name: &str,
        value: &serde_json::Value,
    ) -> Result<()> {
        sqlx::query(
            "INSERT INTO configuration (owner, name, value) VALUES (?, ?, ?)
             ON CONFLICT(owner, name) DO UPDATE SET value = excluded.value",
        )
        .bind(owner)
        .bind(name)
        .bind(serde_json::to_string(value)?)
        .execute(&self.db.pool)
        .await?;
        Ok(())
    }

    /// Remove every configured value for `owner`.
    pub async fn clear_configuration(&self, owner: &str) -> Result<bool> {
        let done = sqlx::query("DELETE FROM configuration WHERE owner = ?")
            .bind(owner)
            .execute(&self.db.pool)
            .await?;
        Ok(done.rows_affected() > 0)
    }

    // --- per-owner state --------------------------------------------------

    pub async fn state_get(&self, owner: &str, key: &str) -> Result<Option<Vec<u8>>> {
        let row = sqlx::query("SELECT value FROM state WHERE owner = ? AND key = ?")
            .bind(owner)
            .bind(key)
            .fetch_optional(&self.db.pool)
            .await?;
        row.map(|r| r.try_get::<Vec<u8>, _>("value").map_err(Into::into))
            .transpose()
    }

    pub async fn state_set(&self, owner: &str, key: &str, value: &[u8]) -> Result<()> {
        sqlx::query(
            "INSERT INTO state (owner, key, value) VALUES (?, ?, ?)
             ON CONFLICT(owner, key) DO UPDATE SET value = excluded.value",
        )
        .bind(owner)
        .bind(key)
        .bind(value)
        .execute(&self.db.pool)
        .await?;
        Ok(())
    }

    /// Every `(key, value)` of `owner` whose key starts with `prefix`.
    pub async fn state_list(&self, owner: &str, prefix: &str) -> Result<Vec<(String, Vec<u8>)>> {
        let rows = sqlx::query(
            "SELECT key, value FROM state WHERE owner = ? AND key LIKE ? ESCAPE '\\' ORDER BY key",
        )
        .bind(owner)
        .bind(format!(
            "{}%",
            prefix
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        ))
        .fetch_all(&self.db.pool)
        .await?;
        rows.into_iter()
            .map(|row| Ok((row.try_get("key")?, row.try_get("value")?)))
            .collect()
    }

    pub async fn state_delete(&self, owner: &str, key: &str) -> Result<bool> {
        let done = sqlx::query("DELETE FROM state WHERE owner = ? AND key = ?")
            .bind(owner)
            .bind(key)
            .execute(&self.db.pool)
            .await?;
        Ok(done.rows_affected() > 0)
    }

    /// Treat the value as a decimal integer counter: add `delta` atomically
    /// and return the new total. A missing or non-numeric value counts as 0.
    pub async fn state_add(&self, owner: &str, key: &str, delta: i64) -> Result<i64> {
        // One statement, no transaction: the arithmetic is done in SQL, so
        // the write lock is taken and released inside a single step and
        // never held while the caller's future waits to be polled again.
        // Two shapes failed before this (the live run, store-busy round):
        //
        // - A deferred transaction that read first and then wrote: once
        //   another connection had committed, SQLite refuses the upgrade at
        //   once (`database is locked`), so the provider's day was lost at
        //   every settle whose grant counters were written beside it.
        // - `BEGIN IMMEDIATE`: the lock was held from the `BEGIN` on, and an
        //   admission's future (an annotate component's inference call) was
        //   not polled again for seconds after it, so every other write of
        //   the daemon, a revoke's deletes among them, waited out the busy
        //   timeout behind it.
        //
        // The value is the same bytes as before (the decimal text, stored
        // as a blob). A value that is not exactly a decimal integer counts
        // as 0; `CAST(… AS INTEGER)` of an overflowing sum saturates, as
        // `saturating_add` did; ASCII whitespace around it is trimmed, as
        // `str::trim` did. (Unlike Rust's `parse`, a leading `+` or a
        // leading zero makes a value count as 0: this store never writes
        // either.)
        let total: String = sqlx::query_scalar(
            "INSERT INTO state (owner, key, value) VALUES (?1, ?2, CAST(CAST(?3 AS TEXT) AS BLOB))
             ON CONFLICT(owner, key) DO UPDATE SET value = CAST(CAST(CAST(
                 CASE WHEN CAST(CAST(trim(CAST(value AS TEXT), char(9, 10, 11, 12, 13, 32)) AS INTEGER) AS TEXT)
                           = trim(CAST(value AS TEXT), char(9, 10, 11, 12, 13, 32))
                      THEN CAST(trim(CAST(value AS TEXT), char(9, 10, 11, 12, 13, 32)) AS INTEGER)
                      ELSE 0 END + ?3
             AS INTEGER) AS TEXT) AS BLOB)
             RETURNING CAST(value AS TEXT)",
        )
        .bind(owner)
        .bind(key)
        .bind(delta)
        .fetch_one(&self.db.pool)
        .await
        .context("add to a counter")?;
        total
            .parse()
            .with_context(|| format!("read back the counter's total `{total}`"))
    }

    /// The integer counter at `key`, or 0.
    pub async fn state_counter(&self, owner: &str, key: &str) -> Result<i64> {
        Ok(self
            .state_get(owner, key)
            .await?
            .and_then(|v| String::from_utf8(v).ok())
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0))
    }
}

// --- owned state (`icanhaz:nocap/state`) ------------------------------------
//
// What components keep through the daemon: rows per owner (the provider a
// grant was consented for) and space (the owner's own, or one per principal
// holding a grant), each with an optional expiry. The host resolves owner and
// space from the grant; this layer only stores, expires and counts. An
// expired row is invisible from the moment it expires (every read filters on
// `expires`), counts against nothing (`set` deletes the owner's expired rows
// before it counts), and is removed for good by `owned_sweep`.

/// What one owner's rows may add up to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Quota {
    /// Bytes of keys and values together.
    pub bytes: u64,
    pub keys: u64,
}

/// One space's live rows: how many, and their bytes (keys and values).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Usage {
    pub keys: u64,
    pub bytes: u64,
}

impl Store {
    /// The live value at each of `keys`, in order.
    pub async fn owned_get(
        &self,
        owner: &str,
        space: &str,
        keys: &[String],
        now: i64,
    ) -> Result<Vec<Option<Vec<u8>>>> {
        let mut conn = self.db.pool.acquire().await?;
        let mut out = Vec::with_capacity(keys.len());
        for key in keys {
            let row = sqlx::query(
                "SELECT value FROM owned_state WHERE owner = ? AND space = ? AND key = ?
                 AND (expires IS NULL OR expires > ?)",
            )
            .bind(owner)
            .bind(space)
            .bind(key)
            .bind(now)
            .fetch_optional(&mut *conn)
            .await?;
            out.push(row.map(|r| r.try_get::<Vec<u8>, _>("value")).transpose()?);
        }
        Ok(out)
    }

    /// Write every entry of `entries` (all or none), each expiring at
    /// `expires` when given. `Ok(Err(why))` when the space (`owner`,
    /// `space`) would exceed `quota` afterwards; that is decided before any
    /// entry is written (from the space's live usage, less what the entries
    /// replace, plus what they bring), so a refused call never lifts its
    /// data into the database.
    pub async fn owned_set(
        &self,
        owner: &str,
        space: &str,
        entries: &[(String, Vec<u8>)],
        expires: Option<i64>,
        now: i64,
        quota: Quota,
    ) -> Result<std::result::Result<(), String>> {
        // Deferred, and safe so: its first statement is a write (the expired
        // rows' `DELETE`), which takes the write lock under the busy timeout
        // before anything is read, so no stale read has to be upgraded
        // (test `an_answer_written_beside_other_writers_is_stored`).
        let mut tx = self.db.pool.begin().await?;
        sqlx::query(
            "DELETE FROM owned_state WHERE owner = ? AND space = ? AND expires IS NOT NULL AND expires <= ?",
        )
        .bind(owner)
        .bind(space)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        let usage = usage_in(&mut tx, owner, space, now).await?;
        let (mut keys, mut bytes) = (usage.keys, usage.bytes);
        // A key given twice counts once, at its last value (what lands).
        let mut last: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
        for (key, value) in entries {
            last.insert(key.as_str(), value.len());
        }
        for (key, len) in &last {
            let existing = sqlx::query(
                "SELECT length(value) AS n FROM owned_state WHERE owner = ? AND space = ? AND key = ?",
            )
            .bind(owner)
            .bind(space)
            .bind(*key)
            .fetch_optional(&mut *tx)
            .await?;
            let key_bytes = key.len() as u64;
            if let Some(row) = existing {
                let n: i64 = row.try_get("n")?;
                bytes = bytes.saturating_sub(key_bytes + u64::try_from(n).unwrap_or(0));
            } else {
                keys += 1;
            }
            bytes = bytes.saturating_add(key_bytes + *len as u64);
        }
        if keys > quota.keys {
            return Ok(Err(format!(
                "state quota: {keys} keys in this space, at most {}",
                quota.keys
            )));
        }
        if bytes > quota.bytes {
            return Ok(Err(format!(
                "state quota: {bytes} bytes in this space, at most {}",
                quota.bytes
            )));
        }
        for (key, value) in entries {
            sqlx::query(
                "INSERT INTO owned_state (owner, space, key, value, expires) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(owner, space, key) DO UPDATE SET value = excluded.value, expires = excluded.expires",
            )
            .bind(owner)
            .bind(space)
            .bind(key)
            .bind(value)
            .bind(expires)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(Ok(()))
    }

    /// Delete every row of `owner` in `space` whose key starts with
    /// `prefix` (an exact, case-sensitive prefix); how many went.
    pub async fn owned_delete_prefix(&self, owner: &str, space: &str, prefix: &str) -> Result<u64> {
        // `substr`/`length` count characters on TEXT, consistently on both
        // sides; `LIKE` would need escaping and folds ASCII case.
        let done = sqlx::query(
            "DELETE FROM owned_state WHERE owner = ?1 AND space = ?2
             AND substr(key, 1, length(?3)) = ?3",
        )
        .bind(owner)
        .bind(space)
        .bind(prefix)
        .execute(&self.db.pool)
        .await?;
        Ok(done.rows_affected())
    }

    /// One space's live rows.
    pub async fn owned_usage(&self, owner: &str, space: &str, now: i64) -> Result<Usage> {
        let mut conn = self.db.pool.acquire().await?;
        usage_in(&mut conn, owner, space, now).await
    }

    /// Remove every expired row; how many went.
    pub async fn owned_sweep(&self, now: i64) -> Result<u64> {
        let done =
            sqlx::query("DELETE FROM owned_state WHERE expires IS NOT NULL AND expires <= ?")
                .bind(now)
                .execute(&self.db.pool)
                .await?;
        Ok(done.rows_affected())
    }
}

async fn usage_in(
    conn: &mut sqlx::SqliteConnection,
    owner: &str,
    space: &str,
    now: i64,
) -> Result<Usage> {
    let row = sqlx::query(
        "SELECT COUNT(*) AS keys, COALESCE(SUM(length(CAST(key AS BLOB)) + length(value)), 0) AS bytes
         FROM owned_state WHERE owner = ? AND space = ? AND (expires IS NULL OR expires > ?)",
    )
    .bind(owner)
    .bind(space)
    .bind(now)
    .fetch_one(conn)
    .await?;
    let keys: i64 = row.try_get("keys")?;
    let bytes: i64 = row.try_get("bytes")?;
    Ok(Usage {
        keys: u64::try_from(keys).unwrap_or(0),
        bytes: u64::try_from(bytes).unwrap_or(0),
    })
}

/// Now as Unix seconds: the clock row expiries are compared against.
pub fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

#[cfg(test)]
impl Store {
    /// Close the pool: every later query fails, as a store that refuses
    /// writes would. For tests of what a failed write answers.
    pub(crate) async fn close_for_test(&self) {
        self.db.pool.close().await;
    }
}

/// Today as days since the Unix epoch (UTC): a stable key for per-day counters.
pub fn today() -> i64 {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    (secs / 86_400) as i64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn configuration_and_state_are_generic_per_owner_tables() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source).await?;
        assert!(store.configuration("inference/local").await?.is_empty());

        store
            .set_configuration(
                "inference/local",
                "base_url",
                &serde_json::json!({"str": "http://127.0.0.1:11434/v1"}),
            )
            .await?;
        store
            .set_configuration(
                "inference/local",
                "api_key",
                &serde_json::json!({"secret": "k"}),
            )
            .await?;
        store
            .set_configuration(
                "watch/defaults",
                "recursive",
                &serde_json::json!({"boolean": true}),
            )
            .await?;
        let cfg = store.configuration("inference/local").await?;
        assert_eq!(cfg.len(), 2);
        assert_eq!(cfg[0].0, "api_key");
        assert_eq!(store.owners("inference/").await?, vec!["inference/local"]);
        // A prefix is matched literally: `_` is not a wildcard and case counts.
        store
            .set_configuration(
                "witmproxy/no_shorts/x",
                "k",
                &serde_json::json!({"str": "a"}),
            )
            .await?;
        store
            .set_configuration(
                "witmproxy/noXshorts/y",
                "k",
                &serde_json::json!({"str": "b"}),
            )
            .await?;
        store
            .set_configuration("Inference/upper", "k", &serde_json::json!({"str": "c"}))
            .await?;
        assert_eq!(
            store.owners("witmproxy/no_shorts/").await?,
            vec!["witmproxy/no_shorts/x"]
        );
        assert_eq!(store.owners("inference/").await?, vec!["inference/local"]);

        assert_eq!(store.state_get("inference", "budget:local:1").await?, None);
        assert_eq!(
            store.state_add("inference", "budget:local:1", 40).await?,
            40
        );
        assert_eq!(store.state_add("inference", "budget:local:1", 2).await?, 42);
        assert_eq!(
            store.state_counter("inference", "budget:local:1").await?,
            42
        );
        assert_eq!(store.state_counter("inference", "budget:local:2").await?, 0);
        // The add is SQL arithmetic now: the same bytes as the Rust it
        // replaced wrote (decimal text), a value that is not a number counts
        // as 0, a refund goes below, and the sum saturates.
        assert_eq!(
            store.state_get("inference", "budget:local:1").await?,
            Some(b"42".to_vec())
        );
        store.state_set("inference", "junk", b"12 apples").await?;
        assert_eq!(store.state_add("inference", "junk", 5).await?, 5);
        assert_eq!(store.state_add("inference", "junk", -9).await?, -4);
        assert_eq!(
            store.state_get("inference", "junk").await?,
            Some(b"-4".to_vec())
        );
        store.state_set("inference", "padded", b" 7\n").await?;
        assert_eq!(store.state_add("inference", "padded", 1).await?, 8);
        assert_eq!(
            store.state_add("inference", "full", i64::MAX - 1).await?,
            i64::MAX - 1
        );
        assert_eq!(store.state_add("inference", "full", 10).await?, i64::MAX);
        store.state_set("inference", "blob", b"\x00\x01").await?;
        assert_eq!(
            store.state_get("inference", "blob").await?,
            Some(vec![0, 1])
        );

        // Reopening with the same key sees the same rows.
        drop(store);
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source).await?;
        assert_eq!(
            store.state_counter("inference", "budget:local:1").await?,
            42
        );
        assert!(store.clear_configuration("inference/local").await?);
        assert!(store.state_delete("inference", "blob").await?);
        Ok(())
    }

    /// The owned-state table: spaces are apart, expiry hides a row at once
    /// and frees its quota, `set` past the quota writes nothing, and a
    /// prefix is literal.
    #[tokio::test]
    async fn owned_state_has_spaces_expiry_and_a_quota() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source).await?;
        let quota = Quota { bytes: 64, keys: 3 };
        let now = 1_000;
        let e = |k: &str, v: &str| (k.to_string(), v.as_bytes().to_vec());
        store
            .owned_set("annotate", "provider", &[e("a/1", "x")], None, now, quota)
            .await?
            .map_err(anyhow::Error::msg)?;
        store
            .owned_set(
                "annotate",
                "holder/peer/alice",
                &[e("a/1", "y")],
                None,
                now,
                quota,
            )
            .await?
            .map_err(anyhow::Error::msg)?;
        let keys = vec!["a/1".to_string(), "a/2".to_string()];
        assert_eq!(
            store.owned_get("annotate", "provider", &keys, now).await?,
            vec![Some(b"x".to_vec()), None]
        );
        assert_eq!(
            store
                .owned_get("annotate", "holder/peer/alice", &keys, now)
                .await?,
            vec![Some(b"y".to_vec()), None]
        );
        assert_eq!(
            store
                .owned_get("sha256:other", "provider", &keys, now)
                .await?,
            vec![None, None],
            "another owner sees nothing"
        );
        // Expiry: present before, absent at and after.
        store
            .owned_set(
                "annotate",
                "provider",
                &[e("p/1", "m")],
                Some(now + 60),
                now,
                quota,
            )
            .await?
            .map_err(anyhow::Error::msg)?;
        let p = vec!["p/1".to_string()];
        assert_eq!(
            store
                .owned_get("annotate", "provider", &p, now + 59)
                .await?,
            vec![Some(b"m".to_vec())]
        );
        assert_eq!(
            store
                .owned_get("annotate", "provider", &p, now + 60)
                .await?,
            vec![None]
        );
        // The provider space holds a/1 and p/1; with a/2 and a/3 it would
        // hold four: refused, and nothing of the refused set lands. The
        // holder space's row does not count here (the quota is per space).
        assert_eq!(
            store.owned_usage("annotate", "provider", now).await?.keys,
            2
        );
        let refused = store
            .owned_set(
                "annotate",
                "provider",
                &[e("a/2", "z"), e("a/3", "z")],
                None,
                now,
                quota,
            )
            .await?;
        assert!(refused.unwrap_err().contains("keys"));
        assert_eq!(
            store.owned_get("annotate", "provider", &keys, now).await?[1],
            None
        );
        // Replacing a key adds none: a/1 again fits.
        store
            .owned_set("annotate", "provider", &[e("a/1", "x2")], None, now, quota)
            .await?
            .map_err(anyhow::Error::msg)?;
        store
            .owned_set("annotate", "provider", &[e("a/9", "z")], None, now, quota)
            .await?
            .map_err(anyhow::Error::msg)?;
        assert!(store
            .owned_set("annotate", "provider", &[e("a/2", "z")], None, now, quota)
            .await?
            .is_err());
        store
            .owned_delete_prefix("annotate", "provider", "a/9")
            .await?;
        // Once the mark expired it no longer counts, and the same set fits.
        store
            .owned_set(
                "annotate",
                "provider",
                &[e("a/2", "z")],
                None,
                now + 61,
                quota,
            )
            .await?
            .map_err(anyhow::Error::msg)?;
        // Bytes: a value past the byte quota is refused.
        let big = (String::from("a/3"), vec![0u8; 64]);
        let refused = store
            .owned_set("sha256:other", "provider", &[big], None, now, quota)
            .await?;
        assert!(refused.unwrap_err().contains("bytes"));
        // A prefix is literal: `_` and `%` match only themselves.
        store
            .owned_set(
                "o",
                "provider",
                &[e("a_1", "1"), e("ab1", "2")],
                None,
                now,
                quota,
            )
            .await?
            .map_err(anyhow::Error::msg)?;
        assert_eq!(store.owned_delete_prefix("o", "provider", "a_").await?, 1);
        assert_eq!(
            store
                .owned_delete_prefix("o", "holder/peer/alice", "a")
                .await?,
            0
        );
        assert_eq!(store.owned_delete_prefix("o", "provider", "a").await?, 1);
        // The sweep removes what expired.
        store
            .owned_set("o", "provider", &[e("t", "1")], Some(now + 1), now, quota)
            .await?
            .map_err(anyhow::Error::msg)?;
        assert_eq!(store.owned_sweep(now + 1).await?, 1);
        Ok(())
    }

    /// Found by the live run: a counter add (`state_add`, the provider's day
    /// at every settle) read the counter in a deferred transaction and then
    /// wrote it; when another connection committed in between (the grant's
    /// counters, written by the persistence writer at the same settle), the
    /// write could not upgrade the stale read and failed at once with
    /// `database is locked`, busy timeout or not. Many adds racing many
    /// other writes: every add lands, and the counter is their sum.
    #[tokio::test]
    async fn a_counter_add_racing_other_writers_always_lands() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source).await?;
        // Three rounds of sixteen adds racing sixteen other writes: few
        // enough that none waits past the busy timeout on this machine's
        // encrypted, rollback-journalled store (a write takes some 50 ms),
        // enough that the old deferred add lost (two runs in three).
        let mut failed = Vec::new();
        for round in 0..3 {
            let mut tasks = tokio::task::JoinSet::new();
            for i in 0..16 {
                let adder = store.clone();
                tasks.spawn(async move {
                    adder
                        .state_add("budget", "provider:day", 1)
                        .await
                        .map(drop)
                        .context("add")
                });
                let writer = store.clone();
                tasks.spawn(async move {
                    writer
                        .state_set("grant", &format!("row-{round}-{i}"), b"counters")
                        .await
                        .context("set")
                });
            }
            while let Some(done) = tasks.join_next().await {
                if let Err(e) = done.expect("ran") {
                    failed.push(format!("{e:#}"));
                }
            }
        }
        assert!(
            failed.is_empty(),
            "{} writes failed: {:?}",
            failed.len(),
            failed
        );
        assert_eq!(store.state_counter("budget", "provider:day").await?, 48);
        Ok(())
    }

    /// The owned state store's write (annotate's answers) racing other
    /// writers: every answer lands. `owned_set` opens with a write (the
    /// expired rows' `DELETE`), so its transaction holds the write lock
    /// before it reads the quota, and the busy timeout applies.
    #[tokio::test]
    async fn an_answer_written_beside_other_writers_is_stored() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source).await?;
        let quota = Quota {
            bytes: 1 << 20,
            keys: 1000,
        };
        let mut failed = Vec::new();
        for round in 0..3 {
            let mut tasks = tokio::task::JoinSet::new();
            for i in 0..16 {
                let answers = store.clone();
                tasks.spawn(async move {
                    let entries = vec![(format!("a/{round}/{i}"), b"labels".to_vec())];
                    match answers
                        .owned_set("annotate", "holder", &entries, None, 0, quota)
                        .await
                    {
                        Ok(Ok(())) => Ok(()),
                        Ok(Err(why)) => Err(anyhow::anyhow!("refused: {why}")),
                        Err(e) => Err(e),
                    }
                    .context("answer")
                });
                let writer = store.clone();
                tasks.spawn(async move {
                    writer
                        .state_set("grant", &format!("row-{round}-{i}"), b"counters")
                        .await
                        .context("set")
                });
            }
            while let Some(done) = tasks.join_next().await {
                if let Err(e) = done.expect("ran") {
                    failed.push(format!("{e:#}"));
                }
            }
        }
        assert!(
            failed.is_empty(),
            "{} writes failed: {:?}",
            failed.len(),
            failed
        );
        let keys: Vec<String> = (0..3)
            .flat_map(|r| (0..16).map(move |i| format!("a/{r}/{i}")))
            .collect();
        let stored = store.owned_get("annotate", "holder", &keys, 0).await?;
        assert!(stored.iter().all(Option::is_some), "every answer stored");
        Ok(())
    }
}
