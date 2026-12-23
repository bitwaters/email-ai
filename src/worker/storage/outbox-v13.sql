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
