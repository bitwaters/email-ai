CREATE TABLE saved_searches(id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, filter_json TEXT NOT NULL CHECK(json_valid(filter_json)), updated_at INTEGER NOT NULL);
-- filter_json 存 Query，账号范围在 accountIds。删除时整体移除相关筛选，禁止删空范围后意外变成全局。
-- 其余含引用的设置、记忆和缓存由后台在同一核心事务内清理或失效。
CREATE TRIGGER purge_searches BEFORE DELETE ON accounts BEGIN
 DELETE FROM saved_searches WHERE EXISTS(
  SELECT 1 FROM json_each(filter_json,'$.accountIds') WHERE value=OLD.id
 );
END;
