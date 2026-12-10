-- Apply only to the separate cvnka-purge-db database.
CREATE TABLE IF NOT EXISTS purge_day_requests (
    request_id TEXT PRIMARY KEY,
    emote_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'removed', 'absent', 'failed'))
);
CREATE TABLE IF NOT EXISTS purge_day_revoked_keys (
    key_id TEXT PRIMARY KEY
);
