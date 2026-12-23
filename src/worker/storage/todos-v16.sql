CREATE TABLE todos(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL,
 item_key TEXT NOT NULL, title TEXT NOT NULL, owner TEXT, status TEXT NOT NULL CHECK(status IN ('pending','waiting','done')),
 priority TEXT NOT NULL CHECK(priority IN ('urgent','important','normal')),
 commitment INTEGER NOT NULL DEFAULT 0, needs_review INTEGER NOT NULL DEFAULT 0,
 due_at INTEGER, promised_at INTEGER, time_detail_json TEXT, followup_at INTEGER, snoozed_until INTEGER,
 resolved_at INTEGER, manual_json TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,id), UNIQUE(account_id,item_key)
);
CREATE INDEX todos_list ON todos(account_id,status,due_at,followup_at);
CREATE TABLE todo_events(
 account_id TEXT NOT NULL, todo_id TEXT NOT NULL, revision INTEGER NOT NULL,
 actor TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, before_json TEXT, after_json TEXT NOT NULL,
 evidence_json TEXT NOT NULL, event_key TEXT NOT NULL,
 PRIMARY KEY(account_id,todo_id,revision), UNIQUE(account_id,todo_id,event_key),
 FOREIGN KEY(account_id,todo_id) REFERENCES todos ON DELETE CASCADE
);
-- One approved analysis per logical message. Payload is only validated candidates.
CREATE TABLE todo_inputs(
 account_id TEXT NOT NULL, message_id TEXT NOT NULL, content_hash TEXT NOT NULL,
 candidates_json TEXT NOT NULL, PRIMARY KEY(account_id,message_id),
 FOREIGN KEY(account_id,message_id) REFERENCES messages ON DELETE CASCADE
);
-- evidence_json 保存来源类型、稳定 ID、对象版本与定位，原件不可用时不得伪造可见证据。
