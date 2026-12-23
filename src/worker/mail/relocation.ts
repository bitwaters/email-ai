import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { z } from 'zod'
import type { moveInput, flagOutput } from '../../shared/inbox.ts'
import { mailFingerprint } from './identity.ts'
import type { SimAccount } from './sample-mail.ts'
import type { simulatedProvider, Position } from './device.ts'

type Move = z.infer<typeof moveInput>
type Result = z.infer<typeof flagOutput>[number]['result']
type Op = {
  id: string
  account_id: string
  base_version: string
  state: string
  intent_json: string
  target_json: string
}
type Target = {
  id: string
  generation: string
  folderId: string
  destinationId: string
  from: Position
  destination: string
  fingerprint: string
}
type Intent = { request: string; method: 'MOVE' | 'UIDPLUS'; to?: Position }
type Address = { id: string; purpose: string; generation: string }
type Failure = 'UNSUPPORTED' | 'POLICY' | 'CONFLICT' | 'NEEDS_REVIEW' | 'STORAGE'
export type MoveFault = 'copyRejected' | 'afterCopy' | 'afterMove' | 'afterMark' | 'beforeProof'
const fail = (code: Failure, reason: string): Result => ({
  ok: false,
  error: { code, reason, correlationId: randomUUID() }
})
export function relocationService(
  db: Database.Database,
  provider: ReturnType<typeof simulatedProvider>,
  fault?: MoveFault
) {
  const features = db
    .prepare(
      `SELECT capabilities_json FROM account_capabilities c JOIN accounts a ON c.account_id=a.id WHERE a.id=? AND a.disconnected=0 AND a.protocol='imap_smtp'`
    )
    .pluck()
  const folder = db.prepare(
    `SELECT f.id,f.purpose,c.generation FROM folders f JOIN sync_checkpoints c ON c.account_id=f.account_id AND c.folder_id=f.id WHERE f.account_id=? AND f.purpose=? AND c.backfill_done=1`
  )
  const locate =
    db.prepare(`SELECT l.remote_id,l.remote_version,m.revision,m.fingerprint FROM current_locations l JOIN messages m ON l.account_id=m.account_id AND m.id=l.message_id
 WHERE l.account_id=? AND l.message_id=? AND l.folder_id=? AND l.generation=?`)
  const lookup = db.prepare('SELECT * FROM pending_operations WHERE id=?')
  const update = db.prepare(
    'UPDATE pending_operations SET state=?,intent_json=?,attempts=attempts+? WHERE id=?'
  )
  const pending = db.prepare(
    `SELECT * FROM pending_operations WHERE account_id=? AND kind='move' AND state IN ('queued','checking') ORDER BY rowid`
  )
  const revision = db.prepare('SELECT revision FROM messages WHERE account_id=? AND id=?').pluck()
  function capability(accountId: string) {
    const raw = features.get(accountId)
    if (!raw) return
    const report = JSON.parse(String(raw))
    if (report.receive !== '通过' || !Array.isArray(report.features)) return
    return report.features.includes('MOVE')
      ? 'MOVE'
      : report.features.includes('UIDPLUS')
        ? 'UIDPLUS'
        : undefined
  }
  function resolve(id: string, purpose: string) {
    const rows = folder.all(id, purpose) as Address[]
    return rows.length === 1 && rows[0]?.generation === '1' ? rows[0] : undefined
  }
  function execute(account: SimAccount, op: Op) {
    const t: Target = JSON.parse(op.target_json)
    const intent: Intent = JSON.parse(op.intent_json)
    const mark = (state: string, attempt = 0) => {
      update.run(state, JSON.stringify(intent), attempt, op.id)
      return state
    }
    const method = capability(account.id)
    const from = resolve(account.id, t.from.folder)
    const dest = resolve(account.id, t.destination)
    if (
      method !== intent.method ||
      from?.id !== t.folderId ||
      dest?.id !== t.destinationId ||
      from.generation !== t.generation
    )
      return mark('conflict')
    const read = () => provider.snapshot(account)
    const device = read()
    const original = device.find(t.from)
    // Never issue a second copy or MOVE for an operation whose outcome is unknown.
    if (op.state === 'queued') {
      if (!original) {
        const moved = device.data
          .get(t.destination)
          ?.filter(
            (r) =>
              r.prior?.some((p) => p.folder === t.from.folder && p.uid === t.from.uid) &&
              mailFingerprint(r.mail) === t.fingerprint
          )
        return mark(moved?.length === 1 ? 'done' : 'conflict')
      }
      if (
        original.deleted ||
        original.mail.version !== op.base_version ||
        mailFingerprint(original.mail) !== t.fingerprint
      )
        return mark('conflict')
      const to = { folder: t.destination, uid: device.nextUid(t.destination) }
      if (!Number.isSafeInteger(to.uid) || to.uid < 1 || to.uid > 4294967295) return mark('conflict')
      intent.to = to
      mark('checking', 1)
      if (method === 'UIDPLUS' && fault === 'copyRejected') return mark('failed')
      const kind = method === 'MOVE' ? 'relocate' : 'copy'
      if (!provider.apply(account, { ...t.from, kind, to, operation: op.id }, op.base_version))
        return mark('conflict')
      if (fault === (method === 'MOVE' ? 'afterMove' : 'afterCopy')) return 'checking'
    }
    const to = intent.to
    if (!to || to.folder !== t.destination) return mark('conflict')
    function verified() {
      const target = read().find(to!)
      return (
        !!target &&
        !target.deleted &&
        target.operation === op.id &&
        mailFingerprint(target.mail) === t.fingerprint
      )
    }
    if (fault === 'beforeProof' || !verified()) return mark('conflict')
    const source = read().find(t.from)
    if (!source) return mark('done')
    if (
      method !== 'UIDPLUS' ||
      source.mail.version !== op.base_version ||
      mailFingerprint(source.mail) !== t.fingerprint
    )
      return mark('conflict')
    if (source.deleted && source.deleted !== op.id) return mark('conflict')
    if (!source.deleted) {
      if (!provider.apply(account, { ...t.from, kind: 'deleted', operation: op.id }, op.base_version))
        return mark('conflict')
      if (fault === 'afterMark') return 'checking'
    }
    if (!verified() || read().find(t.from)?.deleted !== op.id) return mark('conflict')
    if (!provider.apply(account, { ...t.from, kind: 'expunge', to, operation: op.id }, op.base_version))
      return mark('conflict')
    return mark(!read().find(t.from) && verified() ? 'done' : 'checking')
  }
  function reconcile(account: SimAccount) {
    let refresh = false
    for (const op of pending.all(account.id) as Op[]) {
      const state = execute(account, op)
      if (state === 'done') refresh = true
    }
    return refresh
  }
  function dispatch(input: Move, accounts: SimAccount[], online: (id: string) => boolean) {
    const request = createHash('sha256')
      .update(JSON.stringify([input.intentId, input.action, input.items]))
      .digest('hex')
    return input.items.map((item, n) => {
      const { accountId, id } = item
      const account = accounts.find((a) => a.id === accountId)
      const operation = input.intentId + ':' + n
      function submit(): Result {
        if (!account || account.disconnected) return fail('POLICY', '请先重新连接邮箱')
        const old = lookup.get(operation) as Op | undefined
        const ok = (): Result => ({
          ok: true,
          value: { accountId, id, revision: Number(revision.get(accountId, id)) }
        })
        if (old) {
          if (old.account_id !== accountId || JSON.parse(old.intent_json).request !== request)
            return fail('CONFLICT', '操作编号已占用')
          return old.state === 'done' || old.state === 'queued'
            ? ok()
            : fail('NEEDS_REVIEW', '请先同步核对移动结果')
        }
        const method = capability(accountId)
        if (!method) return fail('UNSUPPORTED', '此邮箱不支持安全移动，仍可本地归档')
        const from = resolve(accountId, input.action === 'trash' ? 'inbox' : 'trash')
        const dest = resolve(accountId, input.action === 'trash' ? 'trash' : 'inbox')
        if (!from || !dest || from.id === dest.id)
          return fail('UNSUPPORTED', '缺少可核实的来源或目标目录')
        const rows = locate.all(accountId, id, from.id, from.generation) as {
          revision: number
          remote_id: string
          remote_version: string
          fingerprint: string
        }[]
        const row = rows[0]
        if (
          rows.length !== 1 ||
          !row ||
          !row.remote_version ||
          row.revision !== item.revision ||
          !row.fingerprint ||
          !/^([1-9]\d{0,9})$/.test(row.remote_id) ||
          +row.remote_id > 4294967295
        )
          return fail('CONFLICT', '邮件已变化，请刷新后核对')
        if (
          locate.all(accountId, id, dest.id, dest.generation).length ||
          db
            .prepare(
              `SELECT 1 FROM pending_operations WHERE account_id=? AND kind='move' AND json_extract(target_json,'$.id')=? AND state IN ('checking','queued')`
            )
            .get(accountId, id)
        )
          return fail('NEEDS_REVIEW', '请先同步核对移动结果')
        const target: Target = {
          id,
          folderId: from.id,
          generation: from.generation,
          destinationId: dest.id,
          from: { folder: from.purpose, uid: +row.remote_id },
          destination: dest.purpose,
          fingerprint: row.fingerprint
        }
        db.prepare(
          `INSERT INTO pending_operations(id,account_id,kind,target_json,base_version,intent_json,state,created_at) VALUES(?,?,'move',?,?,?,'queued',?)`
        ).run(
          operation,
          accountId,
          JSON.stringify(target),
          row.remote_version,
          JSON.stringify({ request, method }),
          Date.now()
        )
        if (!online(accountId)) return ok()
        const state = execute(account, lookup.get(operation) as Op)
        if (state === 'done') return ok()
        if (state === 'failed') return fail('STORAGE', '复制未成功，原信仍保留')
        return fail('NEEDS_REVIEW', '移动结果尚未核实，请先同步')
      }
      let result: Result
      try {
        result = submit()
      } catch {
        result = fail('NEEDS_REVIEW', '请同步核对移动结果')
      }
      return { item: { id, accountId }, result }
    })
  }
  function notes(id: string) {
    return (
      db
        .prepare(
          `SELECT p.state,m.subject FROM pending_operations p JOIN messages m ON m.account_id=p.account_id AND m.id=json_extract(p.target_json,'$.id')
   WHERE p.account_id=? AND p.kind='move' AND p.state IN ('conflict','queued','checking','failed') ORDER BY p.rowid DESC LIMIT 10`
        )
        .all(id) as { state: string; subject: string }[]
    ).map(
      (r) =>
        (r.state === 'queued'
          ? '等待同步后核对位置'
          : r.state === 'failed'
            ? '复制失败，原信保留'
            : r.state === 'checking'
              ? '移动待核对'
              : '移动冲突，未继续操作') +
        ' · ' +
        r.subject.slice(0, 80)
    )
  }
  return { dispatch, reconcile, notes }
}
