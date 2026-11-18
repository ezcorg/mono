// SPDX-License-Identifier: AGPL-3.0-only
//! `witm db key show` and `witm db key move --to file|keychain`: where this
//! instance's database key is, and moving it between the keychain and the
//! key file (`docs/agent-2026-11-13/install.md`, "Mission 8: the database
//! key").
//!
//! The move is for a person in a session that reaches both (a desktop):
//! say, a database made in the keychain that a service started at boot
//! must open, which has no keychain. It runs under the marker's `flock`
//! ([`ezdb::move_key`]), the lock every command takes to read the marker,
//! so no command reads the record mid-move: one started meanwhile waits,
//! then finds the new source. A running proxy is not refused: it holds the
//! key in memory, the database's encryption is unchanged (the key moves,
//! not the database), and its next start reads the new record.

use anyhow::{Context as _, Result};
use conf::{Conf, Subcommands};

use super::GlobalArgs;
use crate::config::{Instance, PluginScopedConfig};

/// Pure dispatcher: `witm db --help` lists only the subcommands.
#[derive(Conf)]
#[conf(serde)]
pub struct DbArgs {
    #[arg(subcommands)]
    pub command: DbCommands,
}

#[derive(Subcommands)]
#[conf(serde)]
pub enum DbCommands {
    /// The database key: where it is (`show`), and moving it (`move`)
    Key(DbKeyArgs),
}

#[derive(Conf)]
#[conf(serde)]
pub struct DbKeyArgs {
    #[arg(subcommands)]
    pub command: DbKeyCommands,
}

#[derive(Subcommands)]
#[conf(serde)]
pub enum DbKeyCommands {
    /// Say where the database's key is (never the key)
    #[conf(serde(rename = "config"))]
    Show(DbKeyShowArgs),
    /// Move the database's key to the key file or the keychain: read from
    /// where it is recorded, written to the other, checked by opening the
    /// database with it, the record updated, the old copy removed last
    #[conf(serde(rename = "config"))]
    Move(DbKeyMoveArgs),
}

impl DbKeyCommands {
    /// The config scope + shared flags of whichever leaf was invoked.
    pub(crate) fn scope(&self) -> (&PluginScopedConfig, &GlobalArgs) {
        match self {
            DbKeyCommands::Show(a) => (&a.config, &a.globals),
            DbKeyCommands::Move(a) => (&a.config, &a.globals),
        }
    }
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct DbKeyShowArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
}

#[derive(Conf)]
#[conf(serde(allow_unknown_fields))]
pub struct DbKeyMoveArgs {
    #[conf(flatten)]
    pub globals: GlobalArgs,
    #[conf(flatten, serde(flatten))]
    pub config: PluginScopedConfig,
    /// Where to: `file` (a 0600 file beside the database) or `keychain`
    #[arg(long = "to", serde(skip))]
    pub to: String,
}

/// Run `witm db key …`.
pub(crate) async fn run(command: &DbKeyCommands) -> Result<()> {
    let (scoped, globals) = command.scope();
    let instance = globals.instance();
    let config = scoped
        .clone()
        .with_resolved_paths(&instance)
        .context("resolve the instance's paths")?;
    let db_path = config.db.db_path.clone();
    match command {
        DbKeyCommands::Show(_) => {
            println!("{}", show(&db_path, &instance));
            Ok(())
        }
        DbKeyCommands::Move(args) => {
            let to = args.to.trim().to_string();
            let db = db_path.clone();
            let instance = instance.clone();
            // Blocking: the lock, the keychain and a runtime of its own to
            // open the database with (`verify`).
            let moved = tokio::task::spawn_blocking(move || move_key(&db, &instance, &to, None))
                .await
                .context("run the move")?
                .context("move the database's key")?;
            println!("{moved}");
            Ok(())
        }
    }
}

/// Where the database's key is, in one line.
pub(crate) fn show(db_path: &std::path::Path, instance: &Instance) -> String {
    let dir = db_path.parent().unwrap_or(std::path::Path::new("."));
    let app = instance.keychain_app();
    let marker = crate::config::key_marker(dir, &app);
    match std::fs::read_to_string(&marker).map(|m| m.trim().to_string()) {
        Ok(label) if label == "keychain" => format!(
            "the database's key ({}) is in the keychain, item `{app}/database` (recorded in {})",
            db_path.display(),
            marker.display()
        ),
        Ok(label) if label == "file" => format!(
            "the database's key ({}) is in the key file {} (recorded in {})",
            db_path.display(),
            dir.join(format!("{app}.key")).display(),
            marker.display()
        ),
        Ok(other) => format!(
            "the database's key ({}) is recorded as held by `{other}` in {}",
            db_path.display(),
            marker.display()
        ),
        Err(_) if db_path.exists() => format!(
            "the database {} exists and nothing records where its key is (no {}); the next \
             command that opens it looks in the keychain and the key file",
            db_path.display(),
            marker.display()
        ),
        Err(_) => format!(
            "no database at {} yet: the first command that opens it chooses (--db-key-source)",
            db_path.display()
        ),
    }
}

/// Move the key of the database at `db_path` to `to`, `fail_at` making a
/// step fail (tests). The keychain must be reachable for either direction.
pub(crate) fn move_key(
    db_path: &std::path::Path,
    instance: &Instance,
    to: &str,
    fail_at: Option<ezdb::MoveStep>,
) -> Result<String> {
    move_key_observed(db_path, instance, to, fail_at, &|| {})
}

/// [`move_key`], calling `checking` each time a key is checked against the
/// database, inside the marker's lock (tests: to hold the move there).
fn move_key_observed(
    db_path: &std::path::Path,
    instance: &Instance,
    to: &str,
    fail_at: Option<ezdb::MoveStep>,
    checking: &(dyn Fn() + Sync),
) -> Result<String> {
    anyhow::ensure!(
        matches!(to, "file" | "keychain"),
        "--to {to}: not one of file, keychain"
    );
    let dir = db_path.parent().unwrap_or(std::path::Path::new("."));
    let app = instance.keychain_app();
    let marker = crate::config::key_marker(dir, &app);
    anyhow::ensure!(
        marker.exists() && db_path.exists(),
        "no database with a recorded key at {} (`witm db key show` says what there is)",
        db_path.display()
    );
    if let Err(why) = ezdb::probe_keychain(&app) {
        anyhow::bail!(
            "the keychain is not reachable from here: {why}. Run `witm db key move` in a \
             session that reaches it (a desktop session of this user)"
        );
    }
    let sources = crate::config::key_sources(dir, &app);
    let db = db_path.to_path_buf();
    let (from, to) = ezdb::move_key(
        &marker,
        &sources,
        to,
        |key| {
            checking();
            opens(&db, key.expose())
        },
        fail_at,
    )
    .context("move the database's key")?;
    tracing::info!(from, to, "moved the database's key");
    Ok(format!(
        "moved the database's key from the {from} to the {to}; {}",
        show(db_path, instance)
    ))
}

/// Whether the database at `db_path` opens with `key`: one query that
/// reads it (SQLCipher checks the key on the first page read).
fn opens(db_path: &std::path::Path, key: &str) -> std::result::Result<(), String> {
    let (db_path, key) = (db_path.to_path_buf(), key.to_string());
    // A runtime of its own, on a thread of its own: called from inside the
    // marker's lock, from a blocking task or a test.
    std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| format!("a runtime to open the database: {e}"))?;
        runtime.block_on(async {
            let db = ezdb::Db::from_path(&db_path, &key)
                .await
                .map_err(|e| format!("{e:#}"))?;
            let read: std::result::Result<(i64,), _> =
                sqlx::query_as("SELECT COUNT(*) FROM sqlite_master")
                    .fetch_one(&db.pool)
                    .await;
            db.pool.close().await;
            read.map(drop)
                .map_err(|e| format!("the database does not open with the key read back ({e})"))
        })
    })
    .join()
    .map_err(|_panic| "the check panicked".to_string())?
}

#[cfg(test)]
mod tests {
    //! The move, in process, against the fake keychain (`config::db_key_tests`
    //! installs it; these use their own instances).
    use super::*;
    use std::sync::Arc;

    fn fake() -> Arc<ezdb::MemoryKeychain> {
        crate::config::db_key_tests::fake()
    }

    /// A real (encrypted) database with its key in `choice`.
    async fn database(
        name: &str,
        choice: &str,
    ) -> (tempfile::TempDir, std::path::PathBuf, Instance) {
        let dir = tempfile::tempdir().expect("tempdir");
        let instance = Instance::named(name).expect("a name");
        fake().reachable(&instance.keychain_app(), true);
        let db_path = dir.path().join("witmproxy.db");
        let config = crate::config::DbConfig {
            db_path: db_path.clone(),
            db_password: None,
            db_key_source: Some(choice.to_string()),
        };
        let key = config.resolve_password(&instance).expect("a key");
        let db = ezdb::Db::from_path(&db_path, key.expose())
            .await
            .expect("opens");
        sqlx::query("CREATE TABLE t (x)")
            .execute(&db.pool)
            .await
            .expect("a table");
        db.pool.close().await;
        (dir, db_path, instance)
    }

    /// The key this instance resolves now (as the next command would).
    fn resolves(db_path: &std::path::Path, instance: &Instance) -> String {
        crate::config::DbConfig {
            db_path: db_path.to_path_buf(),
            db_password: None,
            db_key_source: None,
        }
        .resolve_password(instance)
        .expect("resolves")
        .expose()
        .to_string()
    }

    fn label(db_path: &std::path::Path, instance: &Instance) -> String {
        let dir = db_path.parent().expect("a dir");
        std::fs::read_to_string(crate::config::key_marker(dir, &instance.keychain_app()))
            .expect("a marker")
            .trim()
            .to_string()
    }

    #[tokio::test]
    async fn the_key_moves_both_ways_and_the_database_still_opens() {
        let (_dir, db_path, instance) = database("dbmove-both", "keychain").await;
        let app = instance.keychain_app();
        let key = resolves(&db_path, &instance);
        let file = db_path.parent().expect("dir").join(format!("{app}.key"));
        assert!(show(&db_path, &instance).contains("keychain"));

        let said = move_key(&db_path, &instance, "file", None).expect("moved");
        assert!(said.contains("from the keychain to the file"), "{said}");
        assert_eq!(label(&db_path, &instance), "file");
        assert_eq!(
            resolves(&db_path, &instance),
            key,
            "the same key, from the file"
        );
        assert!(file.exists());
        assert!(fake().accounts(&app).is_empty(), "the old copy removed");
        assert!(opens(&db_path, &key).is_ok());

        move_key(&db_path, &instance, "keychain", None).expect("moved back");
        assert_eq!(label(&db_path, &instance), "keychain");
        assert_eq!(resolves(&db_path, &instance), key);
        assert!(!file.exists(), "the file removed");
        assert!(
            move_key(&db_path, &instance, "keychain", None).is_err(),
            "already there"
        );
    }

    /// A failure at each step: before the marker, the old source is still
    /// recorded and holds the key, and no stray copy is left; after it (the
    /// old copy's removal failing), the new one is recorded and holds it.
    /// Either way the database opens with what the next command resolves.
    #[tokio::test]
    async fn a_failure_at_any_step_leaves_the_database_openable() {
        use ezdb::MoveStep;
        for (n, step) in [
            MoveStep::Write,
            MoveStep::Verify,
            MoveStep::Marker,
            MoveStep::RemoveOld,
        ]
        .into_iter()
        .enumerate()
        {
            let (_dir, db_path, instance) = database(&format!("dbmove-fail-{n}"), "keychain").await;
            let app = instance.keychain_app();
            let key = resolves(&db_path, &instance);
            let file = db_path.parent().expect("dir").join(format!("{app}.key"));
            let err = move_key(&db_path, &instance, "file", Some(step)).expect_err("failed");
            assert!(format!("{err:#}").contains(&format!("{step:?}")), "{err:#}");
            let recorded = label(&db_path, &instance);
            if step == MoveStep::RemoveOld {
                assert_eq!(recorded, "file", "{step:?}");
            } else {
                assert_eq!(recorded, "keychain", "{step:?}: the old record stands");
                assert!(!file.exists(), "{step:?}: no stray copy");
            }
            assert_eq!(resolves(&db_path, &instance), key, "{step:?}");
            assert!(opens(&db_path, &key).is_ok(), "{step:?}");
        }
        // A keychain that refuses the write: the same.
        let (_dir, db_path, instance) = database("dbmove-refused", "file").await;
        let app = instance.keychain_app();
        let key = resolves(&db_path, &instance);
        fake().fail_writes(&app, true);
        assert!(move_key(&db_path, &instance, "keychain", None).is_err());
        fake().fail_writes(&app, false);
        assert_eq!(label(&db_path, &instance), "file");
        assert_eq!(resolves(&db_path, &instance), key);
    }

    /// The interleaving allowed: commands resolving the key while it moves
    /// wait on the marker's lock and get the one key, from either source.
    #[tokio::test]
    async fn commands_during_a_move_get_the_one_key() {
        // Critique A 7 (M23): the readers start while the move holds the
        // marker's lock (a barrier inside its first check), so the overlap
        // is forced, not left to the scheduler.
        let (_dir, db_path, instance) = database("dbmove-race", "keychain").await;
        let key = resolves(&db_path, &instance);
        let inside = std::sync::Barrier::new(2);
        let first = std::sync::Once::new();
        let ended = std::sync::Mutex::new(None);
        let (keys, started): (Vec<String>, Vec<std::time::Instant>) = std::thread::scope(|scope| {
            let mover = scope.spawn(|| {
                let moved = move_key_observed(&db_path, &instance, "file", None, &|| {
                    first.call_once(|| {
                        inside.wait();
                    });
                });
                *ended.lock().expect("unpoisoned") = Some(std::time::Instant::now());
                moved
            });
            inside.wait();
            let readers: Vec<_> = (0..6)
                .map(|_| {
                    scope.spawn(|| {
                        let started = std::time::Instant::now();
                        (resolves(&db_path, &instance), started)
                    })
                })
                .collect();
            mover.join().expect("joined").expect("moved");
            readers
                .into_iter()
                .map(|r| r.join().expect("joined"))
                .unzip()
        });
        let ended = ended.lock().expect("unpoisoned").expect("the move ended");
        assert!(
            started.iter().all(|s| *s < ended),
            "every reader began mid-move"
        );
        assert!(keys.iter().all(|k| *k == key));
        assert_eq!(label(&db_path, &instance), "file");
    }

    /// Critique A 7: a record that names the wrong source (hand-edited to
    /// `keychain`, a stale keychain item there) with the real key in the
    /// key file: the move is refused before anything is written, and the
    /// real key file is untouched. It used to hit EEXIST writing the file
    /// and then delete it as its own undo.
    #[tokio::test]
    async fn a_stale_record_never_costs_the_real_key() {
        let (_dir, db_path, instance) = database("dbmove-stale", "file").await;
        let app = instance.keychain_app();
        let dir = db_path.parent().expect("dir");
        let file = dir.join(format!("{app}.key"));
        let real = std::fs::read(&file).expect("the real key");
        std::fs::write(crate::config::key_marker(dir, &app), "keychain\n").expect("hand-edited");
        {
            use ezdb::Keychain as _;
            fake()
                .set(&app, "database", "a-stale-key")
                .expect("a stale item");
        }
        let err = move_key(&db_path, &instance, "file", None).expect_err("refused");
        assert!(
            format!("{err:#}").contains("does not open the database"),
            "{err:#}"
        );
        assert_eq!(std::fs::read(&file).expect("still there"), real);
        assert_eq!(fake().accounts(&app), vec!["database".to_string()]);
        assert_eq!(label(&db_path, &instance), "keychain", "nothing changed");
    }

    /// The target already holds the same key: adopted, not overwritten or
    /// removed; another key: refused, naming both, nothing changed.
    #[tokio::test]
    async fn an_existing_target_is_adopted_or_refused_never_overwritten() {
        let (_dir, db_path, instance) = database("dbmove-adopt", "keychain").await;
        let app = instance.keychain_app();
        let key = resolves(&db_path, &instance);
        let file = db_path.parent().expect("dir").join(format!("{app}.key"));
        std::fs::write(&file, format!("{key}\n")).expect("the same key");
        move_key(&db_path, &instance, "file", None).expect("adopted");
        assert_eq!(label(&db_path, &instance), "file");
        assert_eq!(resolves(&db_path, &instance), key);

        let (_dir, db_path, instance) = database("dbmove-other", "keychain").await;
        let app = instance.keychain_app();
        let file = db_path.parent().expect("dir").join(format!("{app}.key"));
        std::fs::write(&file, "another-key\n").expect("another key");
        let err = move_key(&db_path, &instance, "file", None).expect_err("refused");
        let err = format!("{err:#}");
        assert!(err.contains("already holds another key"), "{err}");
        assert!(
            err.contains("key file") && err.contains("keychain item"),
            "{err}"
        );
        assert_eq!(
            std::fs::read_to_string(&file).expect("kept"),
            "another-key\n"
        );
        assert_eq!(label(&db_path, &instance), "keychain");
    }

    /// Critique A 7 (M22): a keychain that reads back another secret than
    /// it was given fails the check; the copy this call made is removed and
    /// the file stays recorded.
    #[tokio::test]
    async fn a_keychain_that_reads_back_another_secret_fails_the_check() {
        let (_dir, db_path, instance) = database("dbmove-lying", "file").await;
        let app = instance.keychain_app();
        let key = resolves(&db_path, &instance);
        fake().lie_on_reads(&app, true);
        let err = move_key(&db_path, &instance, "keychain", None).expect_err("refused");
        fake().lie_on_reads(&app, false);
        assert!(format!("{err:#}").contains("Verify"), "{err:#}");
        assert_eq!(label(&db_path, &instance), "file");
        assert!(fake().accounts(&app).is_empty(), "its own copy removed");
        assert_eq!(resolves(&db_path, &instance), key);
    }

    /// With no keychain reachable, no move is attempted (either way needs
    /// it), and nothing changes.
    #[tokio::test]
    async fn no_move_without_a_keychain() {
        let (_dir, db_path, instance) = database("dbmove-nokeychain", "file").await;
        fake().reachable(&instance.keychain_app(), false);
        let err = move_key(&db_path, &instance, "keychain", None).expect_err("refused");
        assert!(format!("{err:#}").contains("not reachable"), "{err:#}");
        assert_eq!(label(&db_path, &instance), "file");
    }
}
