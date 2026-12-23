import type Database from 'better-sqlite3'
import type { Ref } from '../../shared/messages.ts'
import type { Operation, Response } from '../../shared/accounts.ts'
import { fail } from '../../shared/accounts.ts'

type Signals = {
  from: string
  label?: string
  replyTo?: string
  subject: string
  text: string
  previous?: string
}
const changes = /变更|更换|改为|更新|新[的]?收款|chang(?:e|ed)|replac|nouve(?:au|lle)|modifi/i
const sensitive =
  /银行|账号|账户|收款|付款|税号|证件|身份证|审批权限|收件地址|bank|payment|iban|tax id|identit|paiement|bancaire/i
export function risks(s: Signals) {
  const warnings: string[] = []
  const domain = s.from.split('@').pop()!.toLowerCase()
  const shown = s.label?.match(/[^\s<>@]+@[a-z0-9.-]+/i)?.[0]
  if ((shown && shown !== s.from) || domain.includes('xn--') || /[\p{Cf}]/u.test(s.label ?? ''))
    warnings.push('警惕 · 显示名或域名可疑，请核对实际发件地址')
  if (s.replyTo && s.replyTo !== s.from) warnings.push('警惕 · 回复地址与发件地址不同，请先核实回复对象')
  if (s.previous && s.previous !== s.from)
    warnings.push('注意 · 同名联系人的发件地址已变化，请与历史往来核对')
  const content = s.subject + '\n' + s.text
  if (changes.test(content) && sensitive.test(content))
    warnings.push('高风险 · 涉及付款或身份资料变更，请通过原有可信渠道独立核实')
  if (/\bEORI\b/i.test(content)) warnings.push('注意 · 请先核实清关渠道，再提供税号或签章资料')
  return warnings
}

export function event(db: Database.Database, ref: Ref, kind: string) {
  db.prepare(
    'INSERT INTO audit_events(account_id,kind,at,object_ref,safe_detail_json) VALUES(?,?,?,?,\'{"version":1}\')'
  ).run(ref.accountId, kind, Date.now(), ref.id)
}

export function review(
  db: Database.Database,
  input: Extract<Operation, { kind: 'settings:security' }>['input']
): Response {
  if ('target' in input) {
    const { accountId, id } = input.target
    const state = input.action === 'report' ? 'quarantine' : 'reviewed'
    return db.transaction((): Response => {
      const result = db
        .prepare(
          "UPDATE messages SET policy_json=json_set(policy_json,'$.review',?),revision=revision+1 WHERE account_id=? AND id=?"
        )
        .run(state, accountId, id)
      if (!result.changes) return fail('POLICY')
      db.prepare(
        `INSERT INTO index_changes(account_id,object_key,revision,op) SELECT account_id,id,revision,'upsert' FROM messages WHERE account_id=? AND id=?`
      ).run(accountId, id)
      if (state === 'quarantine') {
        db.prepare('DELETE FROM ai_results WHERE account_id=?').run(accountId)
        db.prepare(
          `UPDATE outbox SET state='confirm',revision=revision+1 WHERE account_id=?
        AND state IN ('ready','offline','undo') AND EXISTS(
        SELECT 1 FROM drafts WHERE account_id=outbox.account_id AND id=outbox.draft_id AND revision=outbox.draft_revision AND ref_message_id=?)`
        ).run(accountId, id)
        db.prepare(
          `UPDATE draft_links SET state='failed' WHERE account_id=? AND state='queued'
        AND EXISTS(SELECT 1 FROM drafts WHERE account_id=draft_links.account_id AND id=draft_links.draft_id AND revision=draft_links.revision AND ref_message_id=?)`
        ).run(accountId, id)
      }
      event(db, input.target, state)
      return { ok: true, value: { state, items: [] } }
    })()
  }
  const items = db
    .prepare(
      input.action === 'events'
        ? 'SELECT account_id AS accountId,object_ref AS id,at,kind FROM audit_events WHERE account_id IS NOT NULL AND object_ref IS NOT NULL ORDER BY seq DESC LIMIT 100'
        : `SELECT account_id AS accountId,id,received_at AS at,'quarantine' AS kind FROM messages WHERE json_extract(policy_json,'$.review')='quarantine' ORDER BY received_at DESC LIMIT 100`
    )
    .all() as { accountId: string; id: string; at: number; kind: string }[]
  return { ok: true, value: { state: input.action, items } }
}
