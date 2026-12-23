CREATE TABLE sync_checkpoints(
 account_id TEXT NOT NULL, folder_id TEXT NOT NULL, generation TEXT NOT NULL,
 cursor_json TEXT NOT NULL, covered_json TEXT NOT NULL, backfill_done INTEGER NOT NULL DEFAULT 0,
 last_reconciled_at INTEGER, PRIMARY KEY(account_id,folder_id),
 FOREIGN KEY(account_id,folder_id) REFERENCES folders ON DELETE CASCADE
);
-- cursor 保存本轮分页链接与最后完成的 delta 或 UID/ModSeq，covered 表示已提交范围。
CREATE TABLE sync_failures(
 account_id TEXT NOT NULL, folder_id TEXT NOT NULL, generation TEXT NOT NULL, remote_id TEXT NOT NULL,
 code TEXT NOT NULL, retry_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(account_id,folder_id,generation,remote_id),
 FOREIGN KEY(account_id,folder_id) REFERENCES folders ON DELETE CASCADE
);

-- The account-wide list is keyed by message, even with multiple active labels.
CREATE VIEW received_messages AS
 SELECT m.* FROM messages m
 WHERE EXISTS(SELECT 1 FROM message_locations l
 WHERE l.account_id=m.account_id AND l.message_id=m.id AND l.active=1);
