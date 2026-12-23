CREATE TABLE audit_events(
 seq INTEGER PRIMARY KEY, account_id TEXT REFERENCES accounts ON DELETE CASCADE,
 kind TEXT NOT NULL, at INTEGER NOT NULL, object_ref TEXT, safe_detail_json TEXT NOT NULL
);
CREATE INDEX audit_object ON audit_events(account_id,object_ref,kind,seq);
