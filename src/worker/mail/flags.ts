import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { SimAccount } from './sample-mail.ts'
import type { Flag, Position, simulatedProvider } from './device.ts'
import type { flagInput, flagOutput } from '../../shared/inbox.ts'
import type { z } from 'zod'
type Input = z.infer<typeof flagInput>
type Item = Input['items'][number]
type Result = z.infer<typeof flagOutput>[number]['result']
type Device = ReturnType<typeof simulatedProvider>
type Target = Position & { folderId: string; generation: string; id: string }
type Location = Target & { revision: number; remote_version: string; flags_json: string }
type Flags = Record<Flag, boolean>
type Intent = { flag: Flag; value: boolean; base: Flags; request: string }
type Op = {
  id: string
  account_id: string
  target_json: string
  intent_json: string
  base_version: string
  state: string
}
const error = (code: 'POLICY' | 'CONFLICT' | 'STORAGE', reason: string): Result => ({
  ok: false,
  error: { code, reason, correlationId: crypto.randomUUID() }
})
export function compareFlag(intent: Intent, version: string, current: Flags & { version?: string }) {
  if (current[intent.flag] === intent.value) return 'satisfied'
  if (version === current.version) return 'write'
  // One independent toggle can merge. A later toggle of the same flag back
  // to its old value is not permission to overwrite the new decision.
  const other = intent.flag === 'seen' ? 'starred' : 'seen'
  return Number(current.version) === Number(version) + 1 &&
    current[other] !== intent.base[other] &&
    current[intent.flag] === intent.base[intent.flag]
    ? 'write'
    : 'conflict'
}
export function flagService(db: Database.Database, provider: Device) {
  const target =
    db.prepare(`SELECT m.id,m.revision,l.folder_id AS folderId,l.generation,COALESCE(f.purpose,f.name) AS folder,CAST(l.remote_id AS INTEGER) AS uid,l.remote_version,l.flags_json
 FROM messages m JOIN current_locations l ON l.account_id=m.account_id AND l.message_id=m.id
 JOIN folders f ON f.account_id=l.account_id AND f.id=l.folder_id
 WHERE m.account_id=? AND m.id=? AND l.generation='1' ORDER BY f.purpose='inbox' DESC LIMIT 1`)
  const exists = db.prepare(
    `SELECT 1 FROM current_locations WHERE account_id=? AND message_id=? AND folder_id=? AND generation=? AND remote_id=?`
  )
  const changed = db.prepare(`UPDATE message_locations SET flags_json=?,remote_version=?
 WHERE account_id=? AND message_id=? AND active=1 AND generation='1'`)
  const read = db.prepare('SELECT revision FROM messages WHERE account_id=? AND id=?').pluck()
  const lookup = db.prepare('SELECT * FROM pending_operations WHERE id=?')
  const pending = db.prepare(
    `SELECT * FROM pending_operations WHERE account_id=? AND kind='flag' AND state='queued' ORDER BY rowid`
  )
  const supersede =
    db.prepare(`UPDATE pending_operations SET state='superseded' WHERE account_id=? AND kind='flag'
 AND state IN ('queued','conflict') AND json_extract(target_json,'$.id')=? AND json_extract(intent_json,'$.flag')=?`)
  const add =
    db.prepare(`INSERT INTO pending_operations(id,account_id,kind,target_json,base_version,intent_json,state,created_at)
 VALUES(?,?,'flag',?,?,?,'queued',?)`)
  const finish = db.prepare('UPDATE pending_operations SET state=?,attempts=attempts+? WHERE id=?')
  const enqueue = db.transaction(
    (item: Item, action: Input['action'], opId: string, request: string) => {
      const { id, accountId, revision } = item
      const previous = lookup.get(opId) as Op | undefined
      if (previous) {
        if (previous.account_id !== accountId || JSON.parse(previous.intent_json).request !== request)
          return error('CONFLICT', '操作编号与原请求不符')
        return
      }
      const row = target.get(accountId, id) as Location | undefined
      if (!row || !row.remote_version) return error('POLICY', '请先同步并核对邮件位置')
      if (revision !== row.revision) return error('CONFLICT', '邮件已变化，请刷新后核对')
      const flag = action === 'seen' || action === 'unseen' ? 'seen' : 'starred'
      const value = action === 'seen' || action === 'star'
      const { folder, uid, generation, folderId } = row
      const base = JSON.parse(row.flags_json)
      supersede.run(accountId, id, flag)
      add.run(
        opId,
        accountId,
        JSON.stringify({ id, folder, uid, generation, folderId }),
        row.remote_version,
        JSON.stringify({ flag, value, base, request }),
        Date.now()
      )
      changed.run(JSON.stringify({ ...base, [flag]: value }), row.remote_version, accountId, id)
    }
  )
  function reconcile(account: SimAccount) {
    for (const op of pending.all(account.id) as Op[]) {
      const t: Target = JSON.parse(op.target_json)
      const intent: Intent = JSON.parse(op.intent_json)
      const location = exists.get(account.id, t.id, t.folderId, t.generation, String(t.uid))
      if (!location) {
        finish.run('conflict', 0, op.id)
        continue
      }
      const remote = provider.snapshot(account).find(t)
      if (!remote) {
        finish.run('conflict', 0, op.id)
        continue
      }
      const decision = compareFlag(intent, op.base_version, remote.mail)
      const applied =
        decision === 'write' &&
        provider.apply(
          account,
          { folder: t.folder, uid: t.uid, kind: 'mark', flag: intent.flag, value: intent.value },
          remote.mail.version!
        )
      const evidence = provider.snapshot(account).find(t)
      const state = evidence?.mail[intent.flag] === intent.value ? 'done' : 'conflict'
      db.transaction(() => {
        if (evidence) {
          const { seen, starred, version } = evidence.mail
          changed.run(JSON.stringify({ version: 1, seen, starred }), version, account.id, t.id)
        }
        finish.run(state, Number(applied), op.id)
      })()
    }
  }
  const issues = db.prepare(`SELECT p.state,m.subject FROM pending_operations p
 JOIN messages m ON m.account_id=p.account_id AND m.id=json_extract(p.target_json,'$.id')
 WHERE p.account_id=? AND p.kind='flag' AND p.state IN ('queued','conflict') ORDER BY p.state,p.rowid DESC LIMIT 10`)
  function notes(id: string) {
    const rows = issues.all(id) as { subject: string; state: string }[]
    return {
      conflict: rows.some((r) => r.state === 'conflict'),
      lines: rows.map(
        (r) =>
          (r.state === 'conflict'
            ? '标记冲突，保留其他设备的状态，请核对'
            : '标记已保存在本机，等待同步') +
          ' · ' +
          r.subject.slice(0, 80)
      )
    }
  }
  function dispatch(input: Input, accounts: SimAccount[], online: (id: string) => boolean) {
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex')
    const first = lookup.get(input.intentId + ':0') as Op | undefined
    const mismatch = first && JSON.parse(first.intent_json).request !== hash
    return input.items.map((item, i) => {
      const { id, accountId } = item
      const account = accounts.find((a) => a.id === accountId)
      function submit(): Result {
        if (!account || account.disconnected) return error('POLICY', '没有对应的已连接账号')
        if (mismatch) return error('CONFLICT', '操作编号与原请求不符')
        const opId = input.intentId + ':' + i
        const invalid = enqueue.immediate(item, input.action, opId, hash)
        if (invalid) return invalid
        if (online(accountId)) reconcile(account)
        const op = lookup.get(opId) as Op
        if (op.state === 'conflict') return error('CONFLICT', '其他设备已修改或移动此邮件，请同步后核对')
        return { ok: true, value: { id, accountId, revision: Number(read.get(accountId, id)) } }
      }
      let result: Result
      try {
        result = submit()
      } catch {
        result = error('STORAGE', '标记未确认，请同步后核对')
      }
      return { item: { id, accountId }, result }
    })
  }
  return { dispatch, reconcile, notes }
}
