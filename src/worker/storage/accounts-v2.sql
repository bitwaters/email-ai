CREATE TABLE account_capabilities(
 account_id TEXT PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
 checked_at INTEGER NOT NULL, capabilities_json TEXT NOT NULL
);
CREATE TABLE folders(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL,
 remote_key TEXT NOT NULL, name TEXT NOT NULL, purpose TEXT,
 PRIMARY KEY(account_id,id), UNIQUE(account_id,remote_key)
);
