# Mission 7: `plugin add` on a fresh install

## Problem

Mission 6's live run: on an empty data directory neither order worked.

- *Add, then run.* `witm plugin add` keyed the new database from ezdb's
  key source (keychain, else `witmproxy.key`); `witm run`'s `provision`
  only knew a password from the config file, so it refused the database
  ("exists but no password was provided").
- *Run, then add.* The running proxy's management API wanted a bearer
  token, which only `witm auth login` (with the password printed at first
  start) gave.

## Design

1. **One key path.** `provision` (`witm run`, `witm service install`) now
   resolves the database key with `DbConfig::resolve_password`, as every
   CLI command already did: an explicit `--db-password` / `DB_PASSWORD` or
   one an older `run` persisted to `config.toml`, a prompt for the bare
   flag, else the recorded source: for a new database a `0600` key file,
   never the keychain; an existing one keeps the source its marker
   records (see Reviews). Whichever command comes first creates the data directory
   (`0700`) and the key; the other opens them. No unencrypted or default
   key anywhere. `run` still creates the admin account and prints its
   generated password once, whoever made the database.
2. **Local operator token.** At each start the proxy writes 32 random
   bytes (hex) `0600` to `<instance root>/operator.token` (temp file with
   that mode, renamed in) once its listeners are bound and `services.json`
   is written, and removes it at shutdown (Unix only). The management API
   accepts it only as `Authorization: Bearer`, as the instance's admin
   account, through the same ACL as a login. `ApiClient::resolve` uses it
   when no `--token` applies and the server is the instance's own daemon
   from `services.json`, over a stored login. It believes the file only if
   the directory (opened `O_DIRECTORY|O_NOFOLLOW`) and the file (`openat`
   from it, `O_NOFOLLOW`, one link), both checked as opened, are this
   uid's and closed to group and others; otherwise it warns, naming the
   fix (`chmod 700 <dir>`), and sends no token. The CLI's client never
   goes through a proxy from the environment.

An opaque token rather than a JWT minted from the signing secret: it dies
with the process that issued it, and is worth nothing to another server.

## Hostile parties: what each can do now that it could not before

- **Remote client of the admin API:** nothing; it never sees the file.
  Wrong tokens are compared in constant time and refused (401).
- **Web page (CSRF):** nothing; the token is never a cookie and only the
  bearer header is read, which a page cannot fill without the token.
- **Local process of another uid:** nothing; the file is `0600` in a
  `0700` directory, and a CLI of another uid refuses a directory not its
  own.
- **Plugin:** nothing new; it has no file access to the data directory,
  and anything that could read the token could read the database key.
- **The owning uid:** nothing new; it could read the database already.

## Proof

- `src/apps/witmproxy/tests/fresh_install.rs` (in `check-witmproxy.sh`):
  the real `witm` binary, one process per command, empty `$HOME`, no
  login, both orders. Both failed first.
- `web/local_operator.rs` tests: mode, directory, symlink, rotation,
  removal, a second link, a symlinked directory. `web/auth_tests.rs`: no,
  wrong and cookie-borne credentials 401.
- `tests/fresh_install.rs` also: two to four commands started together on
  an empty directory, a failed second `run`, SIGKILL and restart, a stale
  login, `HTTPS_PROXY` pointing at a decoy. `tests.rs`: a plugin scoped to
  every host sees nothing of a request to the web port.

## Reviews

Host review 12 (H) and the critique of items 1 and 5 (numbers), fix round
A. One commit each on `wip/m7a`.

| Finding | What changed |
|---|---|
| H1 (a): the CLI sent the operator token through `HTTPS_PROXY` | `ApiClient` is `.no_proxy()`; TODO: an explicit `--proxy` for a remote server behind one |
| H1 (b), m82: traffic to witm's own listeners | tunnelled blind, never intercepted or shown to a plugin, not refused (`proxy/own.rs`): the web or proxy port on an address of this machine (loopback, unspecified, interfaces), after resolution; before, the web port matched by port alone and the proxy port was intercepted |
| H1 (c), mission 7 T1: a CONNECT to witm's own *proxy* port | refused with a fixed 403, warned once per client: the inner connection came from loopback, so a tenant's client could launder its identity (its tenant's plugins and egress policy) by proxying through the proxy to the proxy. Only the web port is tunnelled blind. Fix round C (critique 3): the name was resolved for the check and again for the dial, so a name answering a public address first and loopback next reached the proxy port; the blind tunnel now checks the connected socket's peer address before a byte is relayed, and the transparent path refuses traffic to the proxy port too |
| H2: first-use key creation unserialised | ezdb `flock`s `<marker>.lock` around the marker's read and write, and `<db>.lock` around migrations |
| H5 = 1: a failed second `witm run` deleted the live token | generated before start, written after the listeners and `services.json`; a process that never wrote it removes nothing |
| 2: where a new database's key lives | the key file, from every command; an existing database follows its marker, keychain included (`config::key_plan`) |
| 3: an existing database with no known key got a fresh one | refused with the old error, nothing created (`ezdb::KeySource::resolve_existing`) |
| 4: `read()` checked the directory by path | `O_DIRECTORY|O_NOFOLLOW` directory, `fstat`, `openat`, `fstat` with `st_nlink == 1`; a symlinked data directory is refused |
| 6: a token no client reads off Unix | issued on Unix only, TODO for Windows |
| 8: a stored login hid the operator token | the token wins for this instance's own proxy; `--token` still wins over both |
| 10: SIGKILL, then start | tested: old token refused, new one in the file, `plugin add` works |

# Mission 8: the database key (A2)

The maintainer's answer to mission 7's question 10: "On a desktop the
default is the native keychain where one is reachable; there is an option
to choose (keychain or key file). Keep what made the key file necessary
working: `witm run` and `witm plugin add` agree on the source, and a
service started at boot with no keychain still opens its database. An
existing database follows its recorded source."

## Design

1. **An existing database follows its marker** (`<app>.key-source`:
   `keychain` or `file`), always; only `witm db key move` changes it. A
   database with no marker is handled as mission 7 did (a key a source
   already holds is used and recorded; none is created).
2. **A new database**: `--db-key-source auto|keychain|file`
   (`DB_KEY_SOURCE`, `db_key_source` under `[db]`) on every command that
   opens the database, decided by one function under the marker's `flock`
   (the one that guards creation), the marker written before the database
   is first opened. `auto` (default): the keychain if a bounded (2 s)
   probe finds it reachable (a write read back and removed; on Linux no
   session bus, no Secret Service or a locked collection that would
   prompt are "not reachable"; nothing left behind), else the key file.
   `keychain`: required, an error naming `--db-key-source file` if not
   reachable. `file`: the `0600` file in the `0700` root, as before.
3. **Logged once at info by the creator**, with why; later opens at
   debug.
4. **A service at boot with no keychain**: a new database gets the file
   (`auto`), said. An existing `keychain` one fails with one error (whose
   keychain, why none here, the command that fixes it); never a second
   key, never a file that does not hold the key.
5. **`witm db key show`** (the source, never the key) and **`witm db key
   move --to file|keychain`**: read from the recorded source, write to
   the other, verify by opening the database with the key read back,
   update the marker, remove the old copy last; any failure before the
   marker leaves the old source recorded and holding the key.
6. Tests as the brief lists them.

## As built

- **One decision**: `config::resolve_key` through
  `ezdb::resolve_or_create`, which holds the marker's lock while it reads
  the marker, and, with neither marker nor database, runs the choice (the
  probe too), creates the key and writes the marker. `KeyPlan` is gone:
  the same three cases are taken under the lock instead of before it.
- **The seam**: `ezdb::Keychain` (get, set, delete, and a known reason it
  is unreachable), `PlatformKeychain` through `keyring`, a process-wide
  slot (`set_keychain`), and `MemoryKeychain` for tests (every service
  unreachable until a test opens its own, so other tests still see no
  keychain; a write can be made to fail). On Linux an unset
  `DBUS_SESSION_BUS_ADDRESS` is "not reachable" without trying (keyring
  would try to autolaunch a bus). The probe runs on a thread it abandons
  after 2 s, so a prompt never blocks the start; its item is a fresh
  account under the instance's service, removed again (a failed removal
  counts as not reachable).
- **The log line**, e.g. `INFO witmproxy::config: the database's key: a key
  file at …/witmproxy.key: no session bus (DBUS_SESSION_BUS_ADDRESS is
  unset)`; `the keychain: reachable`; `…: chosen with --db-key-source
  file`.
- **The one error** (run here, a marker rewritten to `keychain`):

  ```
  Error: resolve the database password
  Caused by:
      the database at …/witmproxy.db's key is in the keychain of the session that
      created it (as …/witmproxy.key-source records), and this process cannot
      reach a keychain: no session bus (DBUS_SESSION_BUS_ADDRESS is unset).
      Nothing was created or changed. In a desktop session of this user, run
      `witm db key move --to file` (add the same --instance or --user) …
  ```
- **The move decides the interleaving by the lock**, not by refusing a
  running proxy: it runs under the marker's `flock`, which every command
  takes to read the marker, so a command started meanwhile waits and then
  reads the new record; a running proxy holds its key in memory and the
  database is not re-encrypted (the key moves, not the database), so it
  is unaffected and its next start reads the new record. Both directions
  need the keychain reachable (it is read or written); without it the
  move is refused before anything is touched. A failure before the marker
  removes the new copy again; a failure removing the old copy leaves the
  new one recorded and both holding the same key.
- **`witm db key show`** says the source and where (the file's path, the
  keychain item `<app>/database`), or that there is no database yet.

Tests: `config/db_key_tests.rs` (fake keychain: `auto` reachable takes
the keychain and leaves no probe item, a second command agrees whatever
its flag; `auto` with none takes the file; `file` with a keychain;
`keychain` with none refused, nothing created; a keychain-recorded
database with none: the one error, no second key, untouched; six threads
racing on an empty directory under `file`, `keychain` and `auto`-none,
one key each round); `cli/db.rs` (the move both ways, the database
opening after; a failure injected at each of the four steps and a
keychain refusing the write, each leaving the database openable by what
the next command resolves; six resolves during a move all get the one
key; no move without a keychain); `tests/fresh_install.rs` (the real
binary: both orders under `file` and under `auto` with no keychain,
which is the service-at-boot case, the creator's log line once; H2's
racing commands alternating the two; a keychain-recorded database with
no keychain: one error from `plugin list` and from `run`, the key file,
database and marker unchanged). None failed first: they test new
behaviour.

**Not exercised here**: the real Secret Service and the macOS Keychain
(this VM has no session bus and no Secret Service). On a desktop, the
maintainer should try:

```sh
witm plugin list --instance keytest -v      # a new database: "the database's key: the keychain: reachable"
witm db key move --instance keytest --to file && witm db key show --instance keytest
env -u DBUS_SESSION_BUS_ADDRESS witm plugin list --instance keytest   # after `move --to keychain`: the one error (Linux)
```

**Hostile parties.** A plugin, a web page, a remote peer: nothing new;
none reaches the key, the marker or the CLI. A local process of another
uid: cannot read the `0600` key file in the `0700` root, nor this user's
keychain; cannot take the marker's lock file (`0600`) to stall a start.
The probe's item is this user's, removed at once. The same uid could read
the key already (file or keychain).

## After the critique (mission 8, fix round A)

- **2: `-v` printed the key.** sqlx logged the connection's `PRAGMA key`
  at DEBUG; ezdb's connections log no statement now.
- **1: `witm service install` put the key in the keychain** of the
  installing session, which the service at boot cannot read, and that
  read had no bound. `service install` provisions with `file` unless
  `--db-key-source` is given (said at info); every keychain read is
  bounded by the probe's 2 s, past which it is "not reachable" and a
  recorded-`keychain` database gets the one error.
- **7: `db key move` could delete the real key.** It checks the recorded
  key against the database before writing anything, never overwrites a
  target (the same key is adopted, another refused naming both) and
  undoes only what it created.
- **11, 12**: the marker is written aside and renamed; an empty or
  unknown marker says what it may hold and advises no password; an
  explicit `--db-key-source` against the record is said, naming
  `witm db key move`.
- **13: a locked collection.** On Linux the probe first reads the
  Secret Service's default collection's `Locked` property
  (`dbus-secret-service`, already under `keyring`) and writes nothing
  when it is locked. Tested with the fake only; the real Secret Service
  is not on this VM.

