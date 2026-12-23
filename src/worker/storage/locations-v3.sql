CREATE TABLE message_locations(
 account_id TEXT NOT NULL, folder_id TEXT NOT NULL, generation TEXT NOT NULL, remote_id TEXT NOT NULL,
 message_id TEXT NOT NULL, flags_json TEXT NOT NULL, remote_version TEXT, active INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(account_id,folder_id,generation,remote_id),
 FOREIGN KEY(account_id,folder_id) REFERENCES folders ON DELETE CASCADE,
 FOREIGN KEY(account_id,message_id) REFERENCES messages ON DELETE CASCADE
);
CREATE INDEX location_item ON message_locations(account_id,message_id);
CREATE INDEX threads_subject ON threads(account_id,subject_key,updated_at);
CREATE INDEX messages_fingerprint ON messages(account_id,fingerprint);
