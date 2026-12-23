CREATE TABLE pending_operations(
 id TEXT PRIMARY KEY NOT NULL, account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
 kind TEXT NOT NULL, target_json TEXT NOT NULL, base_version TEXT, intent_json TEXT NOT NULL,
 state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX pending_account ON pending_operations(account_id,state,kind,created_at);
