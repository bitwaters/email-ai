-- 阶段 0 的独立加密向量库验证样例，要求 sqlite-vec。阶段 5 的分账号模型空间见 src/worker/search/vectors.ts。
-- 实际按已验证的正整数维度和固定模板创建独立空间。1024 不是全局常量，不接受任意标识符。
PRAGMA foreign_keys=ON;
BEGIN;
CREATE TABLE space(
 id INTEGER PRIMARY KEY CHECK(id=1), model TEXT NOT NULL, version TEXT NOT NULL,
 dimensions INTEGER NOT NULL CHECK(dimensions=1024), normalization TEXT NOT NULL
);
CREATE TABLE chunks(
 rowid INTEGER PRIMARY KEY, space_id INTEGER NOT NULL DEFAULT 1 REFERENCES space,
 account_id TEXT NOT NULL, source_key TEXT NOT NULL, revision INTEGER NOT NULL,
 part_key TEXT NOT NULL, policy_ref TEXT NOT NULL, content_key TEXT NOT NULL,
 UNIQUE(account_id,source_key,revision,part_key)
);
CREATE INDEX chunk_cleanup ON chunks(account_id,source_key);
CREATE VIRTUAL TABLE embeddings USING vec0(embedding float[1024]);
-- embeddings.rowid = chunks.rowid，写入和删除在同库事务中完成。复核允许的候选 ID 后检索。
CREATE TRIGGER drop_vector AFTER DELETE ON chunks BEGIN
 DELETE FROM embeddings WHERE rowid=OLD.rowid;
END;
PRAGMA user_version=1;
COMMIT;
