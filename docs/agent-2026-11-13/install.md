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
   flag, else the recorded keychain-or-`0600`-key-file source, created on
   first use. Whichever command comes first creates the data directory
   (`0700`) and the key; the other opens them. No unencrypted or default
   key anywhere. `run` still creates the admin account and prints its
   generated password once, whoever made the database.
2. **Local operator token.** At each start the proxy writes 32 random
   bytes (hex) `0600` to `<instance root>/operator.token` (temp file with
   that mode, renamed in), and removes it at shutdown. The management API
   accepts it only as `Authorization: Bearer`, as the instance's admin
   account, through the same ACL as a login. `ApiClient::resolve` uses it
   when no `--token` or stored login applies and the server is the
   instance's own daemon from `services.json`. It believes the file only if
   the directory and the file (opened `O_NOFOLLOW`, checked as opened) are
   this uid's and closed to group and others; otherwise it warns, naming
   the fix (`chmod 700 <dir>`), and sends no token.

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
  removal. `web/auth_tests.rs`: no, wrong and cookie-borne credentials 401.
