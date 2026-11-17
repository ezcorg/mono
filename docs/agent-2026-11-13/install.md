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
