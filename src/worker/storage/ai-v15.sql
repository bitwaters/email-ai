CREATE TABLE settings(key TEXT PRIMARY KEY NOT NULL, value_json TEXT NOT NULL, revision INTEGER NOT NULL);
-- jobs 仅含引用，不保存完整提示词。旧来源失效时禁止回写或使用缓存。
CREATE TABLE ai_jobs(
 id TEXT PRIMARY KEY NOT NULL, account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
 kind TEXT NOT NULL, scope_ref TEXT NOT NULL, cache_key TEXT NOT NULL, priority INTEGER NOT NULL,
 state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, lease_until INTEGER, error_code TEXT
);
CREATE UNIQUE INDEX job_dedupe ON ai_jobs(account_id,kind,cache_key) WHERE state IN ('queued','running','review');
CREATE INDEX jobs_due ON ai_jobs(state,priority,next_at);
CREATE TABLE ai_usage(
 id TEXT PRIMARY KEY NOT NULL, account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
 job_id TEXT NOT NULL, at INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, kind TEXT NOT NULL,
 budget_day TEXT NOT NULL, currency TEXT NOT NULL,
 pricing_json TEXT NOT NULL, tokens_json TEXT, reserved_micro INTEGER NOT NULL CHECK(reserved_micro>=0),
 cost_micro INTEGER CHECK(cost_micro>=0), state TEXT NOT NULL, data_classes_json TEXT NOT NULL
);
CREATE INDEX usage_period ON ai_usage(at,account_id,state);
-- 全局日/月预算按固定账务日 YYYY-MM-DD 和预算币种统计。移除前结清可确定的费用，
-- 未发起的预留结为 0，未确定费用按保守预留计。只保留本周期匿名合计，不能再关联账号或内容。
-- 旧快照缺失的当期流水不能视为零。恢复后用 settings 保留覆盖截止点与待核标记，核清前暂停自动付费。
CREATE TABLE budget_carry(
 budget_day TEXT NOT NULL, currency TEXT NOT NULL, amount_micro INTEGER NOT NULL CHECK(amount_micro>=0),
 PRIMARY KEY(budget_day,currency)
);
CREATE TRIGGER carry_spend BEFORE DELETE ON accounts BEGIN
 INSERT INTO budget_carry(budget_day,currency,amount_micro)
 SELECT budget_day,currency,sum(coalesce(cost_micro,reserved_micro)) FROM ai_usage
 WHERE account_id=OLD.id GROUP BY budget_day,currency
 ON CONFLICT(budget_day,currency) DO UPDATE SET amount_micro=amount_micro+excluded.amount_micro;
END;
-- 清除账号的同一事务中清掉已过预算周期的汇总。预算检查只加一次 carry 与仍在库的用量。
CREATE TABLE ai_results(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, kind TEXT NOT NULL, cache_key TEXT NOT NULL,
 source_json TEXT NOT NULL, language TEXT, result_json TEXT NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,kind,cache_key)
);
