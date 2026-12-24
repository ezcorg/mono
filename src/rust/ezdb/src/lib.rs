// SPDX-License-Identifier: AGPL-3.0-only
//! `ezdb`: an encrypted SQLite store shared by the ezco hosts.
//!
//! The database is SQLCipher (via `libsqlite3-sys`'s bundled build), so the
//! file is encrypted at rest. What makes that worth anything is where the key
//! lives: [`KeySource`] resolves it from the OS keychain when one is available
//! and otherwise from a key file beside the database with `0600` permissions,
//! creating either on first use and recording which one holds it in a
//! `<app>.key-source` marker beside the database, so later opens use that
//! source alone. A caller that already holds a passphrase (witmproxy's
//! `--db-password`) passes it directly.
//!
//! Migrations stay with each application: `sqlx::migrate!` needs a path
//! relative to the calling crate, so apps hold the `Migrator` and hand it to
//! [`Db::migrate_with`].

pub mod key;

use std::path::Path;
use std::str::FromStr;

use anyhow::{Context as _, Result};
use sqlx::ConnectOptions as _;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Sqlite, SqlitePool, Transaction};

pub use key::{
    Key, KeyError, KeySource, Keychain, MemoryKeychain, MoveStep, Resolution, keychain, move_key,
    probe_keychain, resolve_or_create, set_keychain,
};

/// A pool over one encrypted SQLite file.
#[derive(Clone)]
pub struct Db {
    pub pool: SqlitePool,
}

/// A row type that knows how to insert itself.
pub trait Insert: Send + Sync {
    fn insert_tx(
        &self,
        db: &mut Db,
    ) -> impl std::future::Future<Output = Result<Transaction<'_, Sqlite>>> + Send;

    fn insert(&self, db: &mut Db) -> impl std::future::Future<Output = Result<()>> + Send {
        async move {
            let tx = self.insert_tx(db).await?;
            tx.commit().await?;
            Ok(())
        }
    }
}

impl Db {
    pub fn new(pool: SqlitePool) -> Self {
        Db { pool }
    }

    /// Open (creating if missing) the database at `db_path` with `key` as the
    /// SQLCipher passphrase. Accepts a plain path or a `sqlite://` URL.
    pub async fn from_path(db_path: impl AsRef<Path>, key: &str) -> Result<Self> {
        let db_path_str = db_path.as_ref().to_string_lossy();
        let url = if db_path_str.starts_with("sqlite://") {
            db_path_str.to_string()
        } else {
            format!("sqlite://{db_path_str}")
        };
        // A new database is this user's alone, whatever the umask: SQLite
        // gives its journals the database's mode. One that is there keeps
        // the mode it has.
        #[cfg(unix)]
        if !db_path_str.starts_with("sqlite:") && !db_path_str.contains(":memory:") {
            use std::os::unix::fs::OpenOptionsExt;
            // A failure here (the file exists, the directory does not) is the
            // open's to report, below.
            let _ = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(db_path.as_ref());
        }
        // SQLCipher wants `PRAGMA key = '<passphrase>'` — a SQL string literal.
        // sqlx emits the pragma value verbatim, so quote it here and double any
        // embedded single quotes; otherwise a passphrase containing a hyphen,
        // space, or quote produces a syntax error or the wrong key.
        let quoted_key = format!("'{}'", key.replace('\'', "''"));
        let options = SqliteConnectOptions::from_str(&url)
            .with_context(|| format!("database url {url}"))?
            .pragma("key", quoted_key)
            .create_if_missing(true)
            // sqlx logs each statement at DEBUG, and the connection's first
            // is `PRAGMA key = '<passphrase>'`: a `-v` would print the key
            // (critique A 2). No statement of this connection is logged;
            // slow ones neither (their text is the same log).
            .disable_statement_logging();
        let pool = SqlitePool::connect_with(options)
            .await
            .with_context(|| format!("open database {db_path_str}"))?;
        Ok(Db { pool })
    }

    /// Open the database at `db_path`, resolving (and on first use creating)
    /// its key through `source`.
    ///
    /// Resolving may block: the keychain is a synchronous D-Bus round trip on
    /// Linux (and a prompt on macOS), so it runs off the async executor.
    pub async fn open(db_path: impl AsRef<Path>, source: &KeySource) -> Result<Self> {
        let source = source.clone();
        let key = tokio::task::spawn_blocking(move || source.resolve())
            .await
            .context("key resolution task")??;
        Self::from_path(db_path, key.expose()).await
    }

    /// Run an application's embedded migrations.
    ///
    /// One process at a time per database file: two processes migrating a
    /// fresh database at once (`witm run &` then `witm plugin add`) both
    /// find a migration unapplied and both run it, and the second fails on
    /// a table the first made. An exclusive lock on `<database>.lock`
    /// serialises them; the second then finds everything applied. An
    /// in-memory database has no file and needs no lock.
    pub async fn migrate_with(&self, migrator: &sqlx::migrate::Migrator) -> Result<()> {
        let (_, _, file): (i64, String, String) = sqlx::query_as("PRAGMA database_list")
            .fetch_one(&self.pool)
            .await
            .context("find the database's file")?;
        let _serialised = if file.is_empty() {
            None
        } else {
            let path = std::path::PathBuf::from(&file);
            Some(
                tokio::task::spawn_blocking(move || key::lock_beside(&path))
                    .await
                    .context("wait for the migration lock")?
                    .with_context(|| format!("lock {file} for its migrations"))?,
            )
        };
        migrator
            .run(&self.pool)
            .await
            .map_err(|e| anyhow::anyhow!("database migration failed: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn count(db: &Db) -> Result<i64> {
        let (n,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM t")
            .fetch_one(&db.pool)
            .await?;
        Ok(n)
    }

    #[tokio::test]
    async fn a_file_key_is_created_once_and_reopens_the_database() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db_path = dir.path().join("store.db");
        let source = KeySource::File(dir.path().join("store.key"));

        let db = Db::open(&db_path, &source).await?;
        sqlx::query("CREATE TABLE t (v TEXT)")
            .execute(&db.pool)
            .await?;
        sqlx::query("INSERT INTO t VALUES ('x')")
            .execute(&db.pool)
            .await?;
        assert_eq!(count(&db).await?, 1);
        drop(db);

        // Same source, same key: the data is there.
        let db = Db::open(&db_path, &source).await?;
        assert_eq!(count(&db).await?, 1);
        drop(db);

        // A different key does not open it (the header is ciphertext).
        let wrong = Db::from_path(&db_path, "not-the-key").await?;
        assert!(count(&wrong).await.is_err());
        Ok(())
    }

    /// Critique A 2: sqlx logs every statement at DEBUG, the connection's
    /// `PRAGMA key = '…'` included, so `witm … -v` printed the database's
    /// key. With every log on (TRACE, every target, the global subscriber:
    /// the SQLite worker logs from a thread of its own), opening, writing
    /// and reading a database logs nothing that holds the key.
    #[tokio::test]
    async fn opening_a_database_never_logs_its_key() -> Result<()> {
        use std::sync::{Arc, Mutex};
        #[derive(Clone, Default)]
        struct Captured(Arc<Mutex<Vec<u8>>>);
        impl std::io::Write for Captured {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                self.0
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let captured = Captured::default();
        let writer = captured.clone();
        tracing::subscriber::set_global_default(
            tracing_subscriber::fmt()
                .with_max_level(tracing::Level::TRACE)
                .with_writer(move || writer.clone())
                .finish(),
        )
        .expect("the only global subscriber of this test binary");
        let dir = tempfile::tempdir()?;
        let key = "a-key-that-must-not-be-logged-0123456789";
        let db = Db::from_path(dir.path().join("logged.db"), key).await?;
        sqlx::query("CREATE TABLE t (x)").execute(&db.pool).await?;
        sqlx::query("SELECT COUNT(*) FROM t")
            .fetch_one(&db.pool)
            .await?;
        db.pool.close().await;
        let text = String::from_utf8_lossy(
            &captured
                .0
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
        .into_owned();
        assert!(!text.contains(key), "the key is in the log:\n{text}");
        Ok(())
    }

    #[tokio::test]
    async fn a_recorded_chain_reopens_with_the_source_that_made_the_key() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let db_path = dir.path().join("store.db");
        let marker = dir.path().join("store.key-source");
        let file = dir.path().join("store.key");

        // Headless: the file is the only source there is.
        let headless = KeySource::Recorded {
            marker: marker.clone(),
            sources: vec![KeySource::File(file.clone())],
        };
        let db = Db::open(&db_path, &headless).await?;
        sqlx::query("CREATE TABLE t (v TEXT)")
            .execute(&db.pool)
            .await?;
        sqlx::query("INSERT INTO t VALUES ('x')")
            .execute(&db.pool)
            .await?;
        drop(db);
        assert_eq!(std::fs::read_to_string(&marker)?, "file\n");

        // Desktop: a chain that would prefer another source. The marker keeps
        // it on the file, so the database opens with the key it was made with.
        let desktop = KeySource::Recorded {
            marker: marker.clone(),
            sources: vec![
                KeySource::Env("EZDB_TEST_KEY_THAT_IS_NOT_SET".to_string()),
                KeySource::File(file.clone()),
            ],
        };
        let db = Db::open(&db_path, &desktop).await?;
        assert_eq!(count(&db).await?, 1);
        drop(db);

        // The key file gone: an error that names the recorded source, and no
        // fresh key that would leave the database silently unopenable.
        std::fs::remove_file(&file)?;
        let Err(err) = Db::open(&db_path, &desktop).await else {
            panic!("opened without the key");
        };
        assert!(
            matches!(
                err.downcast_ref::<KeyError>(),
                Some(KeyError::RecordedKeyMissing { recorded, .. }) if recorded == "file"
            ),
            "{err:#}"
        );
        assert!(!file.exists());
        Ok(())
    }

    #[tokio::test]
    async fn a_chain_falls_through_to_the_first_source_that_works() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("k");
        let source = KeySource::Chain(vec![
            KeySource::Env("EZDB_TEST_KEY_THAT_IS_NOT_SET".to_string()),
            KeySource::File(file.clone()),
        ]);
        let a = source.resolve()?;
        let b = source.resolve()?;
        assert_eq!(a.expose(), b.expose(), "the file key is stable");
        assert!(file.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file)?.permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        Ok(())
    }

    #[test]
    fn a_provided_key_is_used_verbatim_and_never_printed() {
        let source = KeySource::Provided(Key::from("s3cret"));
        let key = source.resolve().map(|k| k.expose().to_string());
        assert_eq!(key.ok().as_deref(), Some("s3cret"));
        assert_eq!(format!("{:?}", Key::from("s3cret")), "[REDACTED]");
    }
}
