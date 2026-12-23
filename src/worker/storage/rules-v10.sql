CREATE TABLE rules(
 id TEXT PRIMARY KEY NOT NULL, account_id TEXT REFERENCES accounts ON DELETE CASCADE,
 kind TEXT NOT NULL, scope_json TEXT NOT NULL, value_json TEXT NOT NULL, revision INTEGER NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX rules_kind ON rules(account_id,kind);
