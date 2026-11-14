-- witmproxy's copy of the grants it holds at icanhaz (`plugins::mirror`),
-- so a start with the daemon away serves what was last known instead of
-- nothing (host review F8). One row per daemon token: its revision, its
-- state as the daemon last said it (`held` is NULL for a revocation's
-- tombstone), and the copy's own counters, which are its budgets'
-- (`calls`, `bytes`; F10). Everything here is checked again when it is
-- read, as anything from disk: canonical scopes, the meet with what the
-- plugin proposes now, the plugin's identity in the subject.
CREATE TABLE icanhaz_mirror (
    token TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    held TEXT,
    counters TEXT NOT NULL DEFAULT '{}',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
-- When the daemon last answered, as wall-clock seconds: what the lease is
-- measured from when the copy is read at a start.
CREATE TABLE icanhaz_mirror_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
