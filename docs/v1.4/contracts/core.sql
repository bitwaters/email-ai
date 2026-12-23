-- Relay V1.4 核心库参考。以独立加密连接在空库验证。正式按阶段分迁移，业务 JSON 均经版本化 schema 校验。
-- 时间为 UTC 毫秒。仅保存受保护凭据的引用。复用账号与资源的组合键，非结构化来源在每次读取时复核权限。
PRAGMA foreign_keys = ON;
BEGIN;
-- 0/1. 账号、能力、配置、目录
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
-- connection 存端口、代理引用等。profile 含别名、签名、附件/草稿策略，缺省按 02-mail。
CREATE TABLE account_capabilities(
 account_id TEXT PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
 checked_at INTEGER NOT NULL, capabilities_json TEXT NOT NULL
);
CREATE TABLE settings(key TEXT PRIMARY KEY NOT NULL, value_json TEXT NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE folders(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL,
 remote_key TEXT NOT NULL, name TEXT NOT NULL, purpose TEXT,
 PRIMARY KEY(account_id,id), UNIQUE(account_id,remote_key)
);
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
-- 仅在核实 UIDVALIDITY、精确移动能力及目标目录后才执行远程移动。
-- target_json 固定源位置、目标与 UID，intent_json 记录复制证据和阶段。结果未知先对账。
CREATE TABLE pending_operations(
 id TEXT PRIMARY KEY NOT NULL, account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
 kind TEXT NOT NULL, target_json TEXT NOT NULL, base_version TEXT, intent_json TEXT NOT NULL,
 state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, created_at INTEGER NOT NULL
);
-- 1. message 单独存在，删除最后一个位置不能级联删除信或任务。
CREATE TABLE threads(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL,
 subject_key TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(account_id,id)
);
CREATE TABLE blobs(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
 digest TEXT NOT NULL, size_bytes INTEGER NOT NULL CHECK(size_bytes>=0), retention TEXT NOT NULL,
 verified_at INTEGER, last_access_at INTEGER, PRIMARY KEY(account_id,id), UNIQUE(account_id,digest)
);
CREATE TRIGGER immutable_blob BEFORE UPDATE OF id,account_id,object_key,digest,size_bytes ON blobs BEGIN
 SELECT RAISE(ABORT,'store new content as a new blob');
END;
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
CREATE TABLE message_locations(
 account_id TEXT NOT NULL, folder_id TEXT NOT NULL, generation TEXT NOT NULL, remote_id TEXT NOT NULL,
 message_id TEXT NOT NULL, flags_json TEXT NOT NULL, remote_version TEXT, active INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(account_id,folder_id,generation,remote_id),
 FOREIGN KEY(account_id,folder_id) REFERENCES folders ON DELETE CASCADE,
 FOREIGN KEY(account_id,message_id) REFERENCES messages ON DELETE CASCADE
);
CREATE INDEX location_item ON message_locations(account_id,message_id);
-- 原件、附件、内嵌图都用 part。未下载可无 blob。清除缓存前必须确认其他引用和备份固定。
CREATE TABLE attachments(
 account_id TEXT NOT NULL, id TEXT NOT NULL, message_id TEXT NOT NULL, part_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('original','inline','attachment')), filename TEXT, mime TEXT,
 cid TEXT, size_bytes INTEGER, blob_id TEXT, state TEXT NOT NULL, extraction_json TEXT,
 PRIMARY KEY(account_id,id), UNIQUE(account_id,message_id,part_id),
 FOREIGN KEY(account_id,message_id) REFERENCES messages ON DELETE CASCADE,
 FOREIGN KEY(account_id,blob_id) REFERENCES blobs
);
CREATE TABLE index_changes(
 seq INTEGER PRIMARY KEY, account_id TEXT NOT NULL, object_key TEXT NOT NULL, revision INTEGER NOT NULL,
 op TEXT NOT NULL CHECK(op IN ('upsert','delete','purge_account')),
 text_done INTEGER NOT NULL DEFAULT 0, vector_done INTEGER NOT NULL DEFAULT 0
);
-- purge_account 使用旧账号 ID，保留到派生库、缓存及文件均清理完毕。提交后可据此续清，不依赖账号外键。
CREATE TABLE contacts(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, address TEXT NOT NULL,
 name TEXT, preferred_lang TEXT, last_seen INTEGER, PRIMARY KEY(account_id,address)
);
-- 2. 不可变草稿版本与发送快照。敏感要点和回译置于 private_json，不能序列化进 envelope 或 mime。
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
-- Separate mutable remote cursors from the immutable local versions.
CREATE TABLE draft_policy(account_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts ON DELETE CASCADE, automatic INTEGER NOT NULL CHECK(automatic IN (0,1)));
CREATE TABLE draft_links(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, draft_id TEXT NOT NULL, remote_id TEXT NOT NULL,
 baseline INTEGER NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, PRIMARY KEY(account_id,draft_id)
);
CREATE TABLE outbox(
 account_id TEXT NOT NULL REFERENCES accounts, id TEXT NOT NULL, intent_id TEXT NOT NULL,
 draft_id TEXT NOT NULL, draft_revision INTEGER NOT NULL, message_id_header TEXT NOT NULL,
 frozen_json TEXT NOT NULL, sent_message_id TEXT, created_at INTEGER NOT NULL,
 undo_until INTEGER NOT NULL, offline_since INTEGER, next_at INTEGER, revision INTEGER NOT NULL DEFAULT 1,
 -- 用户确认停止追查的时刻。保留原结果，原任务永久停止提交。
 stopped_at INTEGER CHECK(stopped_at IS NULL OR state IN ('unknown','partial','accepted','failed')),
 state TEXT NOT NULL CHECK(state IN ('undo','offline','confirm','ready','submitting','unknown','accepted','partial','failed','cancelled')),
 copy_state TEXT NOT NULL DEFAULT 'pending' CHECK(copy_state IN ('pending','saved','failed','unknown','local')),
 PRIMARY KEY(account_id,id), UNIQUE(account_id,intent_id),
 FOREIGN KEY(account_id,draft_id,draft_revision) REFERENCES drafts,
 FOREIGN KEY(account_id,sent_message_id) REFERENCES messages,
 -- 入队和初始意图必须同事务提交。此处允许先写任务，再写意图。
 FOREIGN KEY(account_id,id,intent_id) REFERENCES send_intents(account_id,send_id,intent_id)
   DEFERRABLE INITIALLY DEFERRED
);
-- 所有状态均占用该版本。显式重发或撤销后重新发送用新版本，部分重试沿用原任务。
CREATE UNIQUE INDEX one_send_per_revision ON outbox(account_id,draft_id,draft_revision);
CREATE TRIGGER frozen_send BEFORE UPDATE OF account_id,id,intent_id,draft_id,draft_revision,
 message_id_header,frozen_json ON outbox BEGIN
 SELECT RAISE(ABORT,'send snapshot is immutable');
END;
CREATE TRIGGER keep_stopped BEFORE UPDATE OF stopped_at ON outbox
 WHEN OLD.stopped_at IS NOT NULL AND NEW.stopped_at IS NOT OLD.stopped_at BEGIN
 SELECT RAISE(ABORT,'send permanently stopped');
END;
CREATE TRIGGER protect_unresolved BEFORE DELETE ON outbox
 WHEN OLD.stopped_at IS NULL AND (OLD.state IN ('submitting','unknown') OR EXISTS(
  SELECT 1 FROM outbox_recipients WHERE account_id=OLD.account_id AND send_id=OLD.id AND result='unknown'
 )) BEGIN
 SELECT RAISE(ABORT,'unresolved delivery');
END;
CREATE TRIGGER no_part_update BEFORE UPDATE ON draft_attachments BEGIN
 SELECT RAISE(ABORT,'append a new draft revision');
END;
CREATE TRIGGER no_frozen_part_insert BEFORE INSERT ON draft_attachments
 WHEN EXISTS(SELECT 1 FROM outbox WHERE account_id=NEW.account_id AND draft_id=NEW.draft_id
             AND draft_revision=NEW.revision) BEGIN
 SELECT RAISE(ABORT,'send parts are frozen');
END;
CREATE TRIGGER no_frozen_part_delete BEFORE DELETE ON draft_attachments
 WHEN EXISTS(SELECT 1 FROM outbox WHERE account_id=OLD.account_id AND draft_id=OLD.draft_id
             AND draft_revision=OLD.revision) BEGIN
 SELECT RAISE(ABORT,'send parts are frozen');
END;
CREATE INDEX outbox_due ON outbox(state,next_at,undo_until);
-- outbox_recipients 是冻结信封的逐人快照，包含密送。address 为本任务的稳定信封地址键，保留 local-part，域名按统一规则规范化。
CREATE TABLE outbox_recipients(
 account_id TEXT NOT NULL, send_id TEXT NOT NULL, address TEXT NOT NULL, recipient_type TEXT NOT NULL,
 result TEXT NOT NULL CHECK(result IN ('pending','accepted','failed','unknown','bounced')),
 evidence_json TEXT, PRIMARY KEY(account_id,send_id,address),
 FOREIGN KEY(account_id,send_id) REFERENCES outbox ON DELETE CASCADE
);
CREATE TABLE send_attempts(
 account_id TEXT NOT NULL, send_id TEXT NOT NULL, attempt INTEGER NOT NULL CHECK(attempt>0), intent_id TEXT NOT NULL, started_at INTEGER NOT NULL,
 finished_at INTEGER, targets_json TEXT NOT NULL, phase TEXT NOT NULL, response_json TEXT,
 PRIMARY KEY(account_id,send_id,attempt),
 FOREIGN KEY(account_id,send_id,intent_id) REFERENCES send_intents(account_id,send_id,intent_id) ON DELETE CASCADE
);
-- 初次提交和用户后续复核分别占用意图键，协议证据允许的自动尝试沿用原意图。
CREATE TABLE send_intents(
 account_id TEXT NOT NULL, send_id TEXT NOT NULL, intent_id TEXT NOT NULL, kind TEXT NOT NULL,
 -- 固定当时确认的地址集合。重试意图仅含用户选中的失败者，恢复时不能扩大。
 approved_targets_json TEXT NOT NULL CHECK(json_type(approved_targets_json)='array' AND json_array_length(approved_targets_json)>0),
 confirmed_at INTEGER NOT NULL, PRIMARY KEY(account_id,intent_id), UNIQUE(account_id,send_id,intent_id),
 FOREIGN KEY(account_id,send_id) REFERENCES outbox ON DELETE CASCADE
);
-- 批准集合、冻结信封和尝试均使用同一规范化地址键。初始批准集合不可修改。
CREATE TRIGGER validate_approval BEFORE INSERT ON send_intents BEGIN
 SELECT RAISE(ABORT,'invalid approval') WHERE
  EXISTS(SELECT 1 FROM json_each(NEW.approved_targets_json) WHERE type<>'text' OR trim(value)='')
  OR json_array_length(NEW.approved_targets_json)<>(SELECT count(DISTINCT value) FROM json_each(NEW.approved_targets_json));
END;
-- 在同一领取事务内，后台另核验冻结内容、实际信封、授权、逐人证据及重试上限。
-- 首次必须逐人相等。后续只准明确失败子集，尝试序号从 1 连续递增。
CREATE TRIGGER check_attempt_targets BEFORE INSERT ON send_attempts BEGIN
 SELECT RAISE(ABORT,'send permanently stopped') WHERE EXISTS(
  SELECT 1 FROM outbox WHERE account_id=NEW.account_id AND id=NEW.send_id AND stopped_at IS NOT NULL);
 SELECT RAISE(ABORT,'invalid attempt number') WHERE NEW.attempt<>(
  SELECT coalesce(max(attempt),0)+1 FROM send_attempts WHERE account_id=NEW.account_id AND send_id=NEW.send_id);
 SELECT RAISE(ABORT,'invalid target set') WHERE json_type(NEW.targets_json)<>'array'
  OR json_array_length(NEW.targets_json)=0
  OR json_array_length(NEW.targets_json)<>(SELECT count(DISTINCT value) FROM json_each(NEW.targets_json))
  OR EXISTS(SELECT value FROM json_each(NEW.targets_json)
            EXCEPT SELECT j.value FROM send_intents AS i, json_each(i.approved_targets_json) AS j
            WHERE i.account_id=NEW.account_id AND i.send_id=NEW.send_id AND i.intent_id=NEW.intent_id)
  OR EXISTS(SELECT 1 FROM json_each(NEW.targets_json) AS t
     LEFT JOIN outbox_recipients AS r ON r.account_id=NEW.account_id
       AND r.send_id=NEW.send_id AND r.address=t.value
     WHERE t.type<>'text' OR r.address IS NULL
       OR r.result<>CASE WHEN NEW.attempt=1 THEN 'pending' ELSE 'failed' END);
 -- 上面已验证目标唯一且属于本次批准和冻结集合。首次还须无遗漏，复核后也与初始批准相等。
 SELECT RAISE(ABORT,'incomplete initial envelope') WHERE NEW.attempt=1 AND (
  json_array_length(NEW.targets_json)<>(SELECT count(*) FROM outbox_recipients
    WHERE account_id=NEW.account_id AND send_id=NEW.send_id)
  OR EXISTS(SELECT 1 FROM send_intents i WHERE i.account_id=NEW.account_id
    AND i.send_id=NEW.send_id AND i.intent_id=NEW.intent_id
    AND json_array_length(i.approved_targets_json)<>json_array_length(NEW.targets_json))
  OR NOT EXISTS(SELECT 1 FROM outbox o JOIN send_intents i
    ON i.account_id=o.account_id AND i.send_id=o.id AND i.intent_id=o.intent_id
    WHERE o.account_id=NEW.account_id AND o.id=NEW.send_id
      AND json_array_length(i.approved_targets_json)=json_array_length(NEW.targets_json)
      AND NOT EXISTS(SELECT value FROM json_each(NEW.targets_json)
                     EXCEPT SELECT value FROM json_each(i.approved_targets_json)))
 );
END;
CREATE TRIGGER fixed_intent BEFORE UPDATE ON send_intents BEGIN
 SELECT RAISE(ABORT,'send intent is immutable');
END;
CREATE TRIGGER fixed_attempt BEFORE UPDATE OF account_id,send_id,attempt,intent_id,targets_json ON send_attempts BEGIN
 SELECT RAISE(ABORT,'attempt targets are immutable');
END;
-- 阶段 2 的复核、去重和明确另发保护。模拟服务端数据表仅随开发工程迁移。
ALTER TABLE outbox ADD COLUMN active_intent TEXT;
ALTER TABLE outbox ADD COLUMN reviewed_at INTEGER;
ALTER TABLE send_intents ADD COLUMN decision_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE send_intents ADD COLUMN context_hash TEXT NOT NULL DEFAULT '';
CREATE TRIGGER immutable_role BEFORE UPDATE OF account_id,send_id,recipient_type,address ON outbox_recipients BEGIN
 SELECT RAISE(ABORT,'immutable envelope');
END;
CREATE TRIGGER unique_draft BEFORE INSERT ON drafts WHEN EXISTS (
 SELECT 1 FROM drafts WHERE account_id=NEW.account_id AND id=NEW.id AND revision=NEW.revision
) BEGIN SELECT RAISE(ABORT,'immutable draft'); END;
CREATE TRIGGER unique_task BEFORE INSERT ON outbox WHEN EXISTS (
 SELECT 1 FROM outbox WHERE account_id=NEW.account_id AND (id=NEW.id OR intent_id=NEW.intent_id OR (draft_id=NEW.draft_id AND draft_revision=NEW.draft_revision))
) BEGIN SELECT RAISE(ABORT,'immutable task'); END;
CREATE TRIGGER unique_approval BEFORE INSERT ON send_intents WHEN EXISTS (
 SELECT 1 FROM send_intents WHERE intent_id=NEW.intent_id
) BEGIN SELECT RAISE(ABORT,'immutable intent'); END;
CREATE TRIGGER unique_envelope BEFORE INSERT ON outbox_recipients WHEN EXISTS (
 SELECT 1 FROM outbox_recipients WHERE account_id=NEW.account_id AND send_id=NEW.send_id AND address=NEW.address
) BEGIN SELECT RAISE(ABORT,'immutable envelope'); END;
ALTER TABLE outbox ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0 CHECK(superseded IN (0,1));
-- 禁止用 REPLACE 绕过版本及引用保护。发件快照引用的 blob 不得原地改写。
-- 终态清理前独立保留应归档原件和去重依据，不得让旧版本重新具备发件资格。
CREATE TABLE backup_points(
 id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, snapshot_at INTEGER NOT NULL,
 target_ref TEXT NOT NULL, manifest_ref TEXT, state TEXT NOT NULL, verified_at INTEGER, pinned INTEGER NOT NULL DEFAULT 0
);
-- 1–3. 有范围的术语、模板、规则、AI 配置与预算策略。账号为空仅允许明确的全局设置。
CREATE TABLE rules(
 id TEXT PRIMARY KEY NOT NULL, account_id TEXT REFERENCES accounts ON DELETE CASCADE,
 kind TEXT NOT NULL, scope_json TEXT NOT NULL, value_json TEXT NOT NULL, revision INTEGER NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX rules_kind ON rules(account_id,kind);
CREATE TABLE audit_events(
 seq INTEGER PRIMARY KEY, account_id TEXT REFERENCES accounts ON DELETE CASCADE,
 kind TEXT NOT NULL, at INTEGER NOT NULL, object_ref TEXT, safe_detail_json TEXT NOT NULL
);
-- 3. cache_key 由后台按 03-ai 对完整获准输入生成，含指令、语气、上下文、记忆版本及读写策略。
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
CREATE TABLE memories(
 id TEXT NOT NULL, revision INTEGER NOT NULL, account_id TEXT REFERENCES accounts ON DELETE CASCADE,
 category TEXT NOT NULL, lifetime TEXT NOT NULL, scope_json TEXT NOT NULL,
 content_json TEXT NOT NULL, evidence_json TEXT NOT NULL, policy_json TEXT NOT NULL,
 state TEXT NOT NULL, valid_from INTEGER, valid_to INTEGER, updated_at INTEGER NOT NULL,
 PRIMARY KEY(id,revision)
);
CREATE INDEX memory_scope ON memories(account_id,category,state);
-- memories.id 全局唯一分配，每次修改追加 revision。删除写入失效版本，读取先取最高版本再判状态。
-- time_detail_json 与接口 Task.timeDetails 同形。拆分在一个事务内保留原项、各子项 ID、各自证据和人工决定的关联。
-- 4. 多对多证据和不可混淆的三种业务状态，人工修订不因信件清除而丢失。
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
-- evidence_json 保存来源类型、稳定 ID、对象版本与定位，原件不可用时不得伪造可见证据。
-- One approved analysis per logical message. Payload is only validated candidates.
CREATE TABLE todo_inputs(
 account_id TEXT NOT NULL, message_id TEXT NOT NULL, content_hash TEXT NOT NULL,
 candidates_json TEXT NOT NULL, PRIMARY KEY(account_id,message_id),
 FOREIGN KEY(account_id,message_id) REFERENCES messages ON DELETE CASCADE
);
-- 5. 保存检索条件，不永久保存一份不受权限约束的结果快照。
CREATE TABLE saved_searches(id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, filter_json TEXT NOT NULL CHECK(json_valid(filter_json)), updated_at INTEGER NOT NULL);
-- filter_json 存 Query，账号范围在 accountIds。删除时整体移除相关筛选，禁止删空范围后意外变成全局。
-- 其余含引用的设置、记忆和缓存由后台在同一核心事务内清理或失效。
CREATE TRIGGER purge_searches BEFORE DELETE ON accounts BEGIN
 DELETE FROM saved_searches WHERE EXISTS(
  SELECT 1 FROM json_each(filter_json,'$.accountIds') WHERE value=OLD.id
 );
END;
PRAGMA user_version=1;
COMMIT;
