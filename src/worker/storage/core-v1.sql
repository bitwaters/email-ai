CREATE TABLE accounts(
 id TEXT PRIMARY KEY NOT NULL, address TEXT NOT NULL COLLATE NOCASE UNIQUE,
 provider TEXT NOT NULL, protocol TEXT NOT NULL CHECK(protocol IN ('imap_smtp','graph')),
 disconnected INTEGER NOT NULL DEFAULT 0 CHECK(disconnected IN (0,1)),
 secret_ref TEXT, connection_json TEXT NOT NULL, profile_json TEXT NOT NULL DEFAULT '{}',
 storage TEXT NOT NULL DEFAULT 'standard' CHECK(storage IN ('economy','standard','full')),
 retention TEXT NOT NULL DEFAULT 'sync' CHECK(retention IN ('sync','personal')),
 sent_policy TEXT NOT NULL DEFAULT 'auto' CHECK(sent_policy IN ('auto','provider','append','local')),
 cloud_ai INTEGER NOT NULL DEFAULT 0 CHECK(cloud_ai IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE TABLE threads(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL,
 subject_key TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(account_id,id)
);
CREATE TABLE messages(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL, thread_id TEXT,
 provider_key TEXT, message_id_header TEXT, headers_json TEXT NOT NULL, subject TEXT NOT NULL,
 sender TEXT NOT NULL, recipients_json TEXT NOT NULL, sent_at INTEGER, received_at INTEGER NOT NULL,
 html TEXT, plain TEXT, clean_text TEXT, language TEXT, fingerprint TEXT,
 local_archived INTEGER NOT NULL DEFAULT 0, keep_local INTEGER NOT NULL DEFAULT 0,
 content_state TEXT NOT NULL, policy_json TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(account_id,id), UNIQUE(account_id,provider_key),
 FOREIGN KEY(account_id,thread_id) REFERENCES threads
);
CREATE INDEX messages_header ON messages(account_id,message_id_header);
CREATE INDEX messages_recent ON messages(account_id,received_at DESC,id);
CREATE INDEX messages_thread ON messages(account_id,thread_id,sent_at);
CREATE TABLE index_changes(
 seq INTEGER PRIMARY KEY, account_id TEXT NOT NULL, object_key TEXT NOT NULL, revision INTEGER NOT NULL,
 op TEXT NOT NULL CHECK(op IN ('upsert','delete','purge_account')),
 text_done INTEGER NOT NULL DEFAULT 0, vector_done INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE blobs(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
 digest TEXT NOT NULL, size_bytes INTEGER NOT NULL CHECK(size_bytes>=0), retention TEXT NOT NULL,
 verified_at INTEGER, last_access_at INTEGER, PRIMARY KEY(account_id,id), UNIQUE(account_id,digest)
);
CREATE TRIGGER immutable_blob BEFORE UPDATE OF id,account_id,object_key,digest,size_bytes ON blobs BEGIN
 SELECT RAISE(ABORT,'store new content as a new blob');
END;
CREATE TABLE attachments(
 account_id TEXT NOT NULL, id TEXT NOT NULL, message_id TEXT NOT NULL, part_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('original','inline','attachment')), filename TEXT, mime TEXT,
 cid TEXT, size_bytes INTEGER, blob_id TEXT, state TEXT NOT NULL, extraction_json TEXT,
 PRIMARY KEY(account_id,id), UNIQUE(account_id,message_id,part_id),
 FOREIGN KEY(account_id,message_id) REFERENCES messages ON DELETE CASCADE,
 FOREIGN KEY(account_id,blob_id) REFERENCES blobs
);
CREATE TABLE drafts(
 account_id TEXT NOT NULL REFERENCES accounts, id TEXT NOT NULL, revision INTEGER NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('new','reply','replyAll','forward')), ref_message_id TEXT,
 envelope_json TEXT NOT NULL, editor_json TEXT NOT NULL, private_json TEXT NOT NULL,
 remote_base TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY(account_id,id,revision)
);
-- 版本只追加。正文、附件清单先在同一事务写好，改稿或撤销后继续编辑必须生成新版本。
CREATE TRIGGER no_draft_update BEFORE UPDATE ON drafts BEGIN
 SELECT RAISE(ABORT,'draft revision is immutable');
END;
CREATE TABLE draft_attachments(
 account_id TEXT NOT NULL, draft_id TEXT NOT NULL, revision INTEGER NOT NULL,
 part_id TEXT NOT NULL, blob_id TEXT NOT NULL, meta_json TEXT NOT NULL,
 PRIMARY KEY(account_id,draft_id,revision,part_id),
 FOREIGN KEY(account_id,draft_id,revision) REFERENCES drafts ON DELETE CASCADE,
 FOREIGN KEY(account_id,blob_id) REFERENCES blobs
);
CREATE TABLE memories(
 id TEXT NOT NULL, revision INTEGER NOT NULL, account_id TEXT REFERENCES accounts ON DELETE CASCADE,
 category TEXT NOT NULL, lifetime TEXT NOT NULL, scope_json TEXT NOT NULL,
 content_json TEXT NOT NULL, evidence_json TEXT NOT NULL, policy_json TEXT NOT NULL,
 state TEXT NOT NULL, valid_from INTEGER, valid_to INTEGER, updated_at INTEGER NOT NULL,
 PRIMARY KEY(id,revision)
);
CREATE INDEX memory_scope ON memories(account_id,category,state);
