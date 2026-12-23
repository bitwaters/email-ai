import { z } from 'zod'
import type { DB } from './gateway.ts'
const guard = z.strictObject({
  kind: z.enum(['account', 'folder', 'contact', 'message', 'project', 'part', 'purpose', 'service']),
  id: z.string(),
  level: z.enum(['deny', 'local'])
})
export const policySchema = z.strictObject({
  externalPush: z.literal(false).default(false),
  searchSpace: z.enum(['device', 'device-b', 'embed']).optional(),
  searchRun: z.string().optional(),
  vectorModel: z.enum(['device', 'device-b']).default('device'),
  model: z.enum(['device', 'device-b']).default('device'),
  native: z.enum(['zh-CN', 'en', 'fr', 'ar']).default('zh-CN'),
  target: z.enum(['zh-CN', 'en', 'fr', 'ar']).default('en'),
  translation: z.boolean().default(true),
  autoTranslate: z.boolean().default(true),
  writing: z.boolean().default(true),
  analysis: z.boolean().default(true),
  strict: z.boolean().default(false),
  enabled: z.boolean().default(false),
  automatic: z.boolean().default(false),
  days: z.int().min(1).max(3650).default(30),
  initial: z.boolean().default(false),
  vector: z.boolean().default(false),
  preset: z.enum(['balanced', 'economy', 'quality', 'local']).default('balanced'),
  providers: z.array(z.string()).default([]),
  allowParts: z.array(z.string()).default([]),
  restrictions: z.array(guard).default([]),
  disabledMemory: z.array(z.string()).default([]),
  memory: z.boolean().default(true)
})
export type Policy = z.infer<typeof policySchema>
export function policy(db: DB, account: string) {
  const a = db.prepare('SELECT revision,cloud_ai,disconnected FROM accounts WHERE id=?').get(account) as
    { revision: number; cloud_ai: number; disconnected: number } | undefined
  if (!a) throw Error('POLICY')
  const row = db
    .prepare("SELECT value_json,revision FROM rules WHERE id=? AND account_id=? AND kind='ai'")
    .get('ai:' + account, account) as { value_json: string; revision: number } | undefined
  const global = db
    .prepare("SELECT value_json,revision FROM settings WHERE key='ai'")
    .get() as typeof row
  return {
    active: !a.disconnected,
    cloud: !!a.cloud_ai,
    global: guard.array().parse(JSON.parse(global?.value_json ?? '[]')),
    config: policySchema.parse(JSON.parse(row?.value_json ?? '{}')),
    revision: row?.revision ?? 0,
    stamp: [a.revision, row?.revision ?? 0, global?.revision ?? 0]
  }
}
// Only the backend can enroll a provider or bind a disclosure to one exact part.
export function setPolicy(db: DB, account: string, changes: Partial<Policy>, cloud?: boolean) {
  return db
    .transaction(() => {
      const current = policy(db, account)
      const next = policySchema.parse({ ...current.config, ...changes })
      db.prepare(
        "INSERT INTO rules VALUES(?,?,'ai','{}',?,?,1) ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision"
      ).run('ai:' + account, account, JSON.stringify(next), current.revision + 1)
      if (cloud !== undefined)
        db.prepare('UPDATE accounts SET cloud_ai=? WHERE id=?').run(Number(cloud), account)
      db.prepare('DELETE FROM ai_results WHERE account_id=?').run(account)
    })
    .immediate()
}
export function requireAllowed(ok: unknown): asserts ok {
  if (!ok) throw Error('POLICY')
}
export type Source = {
  sender: string
  subject: string
  clean_text: string
  received_at: number
  revision: number
  policy_json: string
}
export function source(
  db: DB,
  account: string,
  id: string,
  revision: number,
  auth: ReturnType<typeof policy>,
  local: boolean
) {
  const row = db
    .prepare(
      "SELECT sender,subject,clean_text,received_at,revision,policy_json FROM messages WHERE account_id=? AND id=? AND content_state='complete'"
    )
    .get(account, id) as Source | undefined
  requireAllowed(row && row.revision === revision && row.clean_text)
  // Attachments and memories inherit the classification of the entire source.
  if (!local) requireAllowed(!sensitive.test(row.subject + '\n' + row.clean_text))
  const flags = JSON.parse(row.policy_json)
  requireAllowed(
    !flags.remoteGone &&
      flags.review !== 'quarantine' &&
      flags.ai !== 'deny' &&
      (local || !(flags.ai === 'local' || flags.sensitive))
  )
  const folders = db
    .prepare(
      'SELECT folder_id FROM message_locations WHERE account_id=? AND message_id=? AND active=1 ORDER BY folder_id'
    )
    .pluck()
    .all(account, id)
  const scopes = {
    account: [account],
    contact: [row.sender.toLowerCase()],
    message: [id],
    folder: folders,
    project: [flags.project]
  }
  for (const r of [...auth.global, ...auth.config.restrictions]) {
    if (r.kind === 'purpose' || r.kind === 'service' || r.kind === 'part') continue
    if (scopes[r.kind].includes(r.kind === 'contact' ? r.id.toLowerCase() : r.id))
      requireAllowed(local && r.level === 'local')
  }
  return row
}
export const sensitive =
  /验证码|一次性密码|口令|收款账户|开户行|账号变更|变更.{0,10}付款|身份证|银行卡|私钥|password|api[ _-]?key|one.time code|verification code|\biban\b|bank account|(?:\d[ -]?){15,19}/i
