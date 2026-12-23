CREATE TABLE backup_points(
 id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, snapshot_at INTEGER NOT NULL,
 target_ref TEXT NOT NULL, manifest_ref TEXT, state TEXT NOT NULL, verified_at INTEGER, pinned INTEGER NOT NULL DEFAULT 0
);
-- Unpublished uploads and retired objects survive a crash until rechecked.
CREATE TABLE object_cleanup(object_key TEXT PRIMARY KEY NOT NULL);
CREATE INDEX blob_access ON blobs(retention,last_access_at);
CREATE INDEX attachment_object ON attachments(account_id,blob_id);
