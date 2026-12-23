-- A separate simulated provider record, unique even after a lost APPEND answer.
CREATE TABLE simulated_sent(
 uid INTEGER PRIMARY KEY AUTOINCREMENT,account_id TEXT REFERENCES accounts ON DELETE CASCADE NOT NULL,
 send_id TEXT NOT NULL, mail_json TEXT NOT NULL, content_hash TEXT NOT NULL,
 origin TEXT NOT NULL CHECK(origin IN ('provider','append')), UNIQUE(account_id,send_id)
);
INSERT INTO sqlite_sequence(name,seq) VALUES ('simulated_sent',100000);
ALTER TABLE outbox ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0 CHECK(superseded IN (0,1));
