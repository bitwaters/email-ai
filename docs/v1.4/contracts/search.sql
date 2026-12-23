-- 独立加密 search.db。先提交 core.index_changes。每个检索片段有显示来源与稳定位置。
PRAGMA foreign_keys=ON;
BEGIN;
CREATE TABLE documents(
 rowid INTEGER PRIMARY KEY, account_id TEXT NOT NULL, message_id TEXT NOT NULL,
 source_kind TEXT NOT NULL, part_key TEXT NOT NULL, revision INTEGER NOT NULL,
 locator_json TEXT NOT NULL, UNIQUE(account_id,message_id,source_kind,part_key)
);
CREATE VIRTUAL TABLE terms USING fts5(
 sender,subject,body,translation,filenames,extracted,summary, tokenize='unicode61'
);
-- terms.rowid = documents.rowid。索引前双向一致分词。更新先删除旧项再写入相同 rowid。
-- 账号和访问范围从 documents 关联。写入和查询共用同一规范化函数。
-- kind='quantity' 仅对已识别单位消除数值与单位间空白。15 kW 和 15kW 同为 15kW，
-- 1.5kW、150kW、-15kW 分别保留。kind='code' 保留连接符及前导零，R03 与 R3 不合并。
-- 原文及定位仍用于显示与核对，常规 FTS 排名不能将近似值提升为精确命中。
CREATE TABLE exact_terms(
 doc_rowid INTEGER NOT NULL REFERENCES documents(rowid) ON DELETE CASCADE,
 kind TEXT NOT NULL, term TEXT NOT NULL, PRIMARY KEY(doc_rowid,kind,term)
);
CREATE INDEX exact_lookup ON exact_terms(term,kind);
CREATE TRIGGER drop_terms AFTER DELETE ON documents BEGIN
 DELETE FROM terms WHERE rowid=OLD.rowid;
END;
PRAGMA user_version=1;
COMMIT;
