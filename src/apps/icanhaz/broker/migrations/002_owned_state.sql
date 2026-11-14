-- `owned_state`: the state components keep through `icanhaz:nocap/state`.
-- Apart from `state` because it carries what that table does not: a space
-- (the owner's own, or one per principal holding a grant) and an expiry, and
-- because a per-owner quota is counted over it. `owner` is the provider the
-- grant was consented for (a shipped name or a component hash); `space` is
-- `provider` or `holder/<principal kind>/<principal id>`; `expires` is Unix
-- seconds, NULL for never.
CREATE TABLE IF NOT EXISTS owned_state (
    owner   TEXT NOT NULL,
    space   TEXT NOT NULL,
    key     TEXT NOT NULL,
    value   BLOB NOT NULL,
    expires INTEGER,
    PRIMARY KEY (owner, space, key)
);

CREATE INDEX IF NOT EXISTS owned_state_expires ON owned_state (expires)
    WHERE expires IS NOT NULL;
