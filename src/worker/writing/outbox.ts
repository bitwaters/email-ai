import { requireSafeSource } from './projection.ts'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Vault } from '../storage/database.ts'
import type { Decision, Version } from '../../shared/writing.ts'
import { decision } from '../../shared/writing.ts'
import type { Send } from '../../shared/delivery.ts'
import type { Ref } from '../../shared/messages.ts'
import { loadDraft, head } from './drafts.ts'
import { hash, context, redeem } from './check.ts'
import { project, type Projection } from './projection.ts'
import { targets } from './mime.ts'
import { strip } from './parts.ts'
import { saveDraft } from './drafts.ts'
import { assess } from './check.ts'
import { retry, type Retry } from '../../shared/delivery.ts'
import { mime } from './mime.ts'
import { loopback, type Result } from './loopback.ts'
type DB = Database.Database
type Row = {
  superseded: number
  account_id: string
  id: string
  draft_id: string
  draft_revision: number
  intent_id: string
  active_intent: string
  revision: number
  state: Send['state']
  copy_state: Send['copyState']
  stopped_at: number | null
  undo_until: number
  created_at: number
  offline_since: number | null
  message_id_header: string
  frozen_json: string
  reviewed_at: number | null
  next_at: number | null
}
function snapshot(p: Projection) {
  return { ...p, files: p.files.map(({ data, ...file }) => ({ ...file, digest: hash(data) })) }
}
type Frozen = { choice: Decision; content: ReturnType<typeof snapshot>; strict: boolean; stamp: string }
export const frozen = (r: Row) => JSON.parse(r.frozen_json) as Frozen
export const draftOf = (r: Row) => ({
  accountId: r.account_id,
  id: r.draft_id,
  revision: r.draft_revision
})
export function row(db: DB, ref: Ref) {
  const r = db.prepare('SELECT * FROM outbox WHERE account_id=? AND id=?').get(ref.accountId, ref.id) as
    Row | undefined
  if (!r) throw Error('POLICY')
  return r
}
export function view(db: DB, ref: Ref): Send {
  const r = row(db, ref)
  const results = db
    .prepare(
      'SELECT address,result AS state FROM outbox_recipients WHERE account_id=? AND send_id=? ORDER BY rowid'
    )
    .all(ref.accountId, ref.id) as Send['results']
  const p = frozen(r).content
  const detail = [
    '发件人 ' + p.envelope.identityId,
    '主题 ' + p.envelope.subject,
    ...(['to', 'cc', 'bcc'] as const).map(
      (role) => role.toUpperCase() + ' ' + p.envelope[role].join('，')
    ),
    ...p.files.map((f) => f.name + ' · ' + f.bytes + ' B')
  ].join('\n')
  let reviewKey = ''
  try {
    reviewKey = context(db, ref.accountId).stamp
  } catch {}
  const retryable =
    r.state === 'partial' ||
    (r.state === 'failed' &&
      !!db
        .prepare(
          "SELECT json_extract(response_json,'$.code') BETWEEN 400 AND 499 FROM send_attempts WHERE account_id=? AND send_id=? ORDER BY attempt DESC LIMIT 1"
        )
        .pluck()
        .get(r.account_id, r.id))
  return {
    detail,
    retryable,
    reviewed: r.reviewed_at !== null,
    superseded: !!r.superseded,
    reviewKey,
    accountId: ref.accountId,
    id: ref.id,
    revision: r.revision,
    draft: draftOf(r),
    state: r.state,
    subject: frozen(r).content.envelope.subject,
    copyState: r.copy_state,
    undoUntil: r.undo_until,
    ...(r.stopped_at != null ? { stoppedAt: r.stopped_at } : {}),
    results
  }
}
export async function projection(db: DB, vault: Vault, draft: Version) {
  const d = loadDraft(db, draft)
  if (!d) throw Error('POLICY')
  return project(db, vault, d)
}
function replay(db: DB, accountId: string, intentId: string, payload: unknown) {
  const prior = db
    .prepare('SELECT account_id,send_id,decision_hash FROM send_intents WHERE intent_id=?')
    .get(intentId) as { account_id: string; send_id: string; decision_hash: string } | undefined
  if (!prior) return
  if (prior.account_id !== accountId || prior.decision_hash !== hash(payload)) throw Error('POLICY')
  return view(db, { accountId, id: prior.send_id })
}
function record(
  db: DB,
  ref: Ref,
  intentId: string,
  kind: string,
  addresses: string[],
  at: number,
  choice: unknown,
  stamp: string
) {
  db.prepare('INSERT INTO send_intents VALUES(?,?,?,?,?,?,?,?)').run(
    ref.accountId,
    ref.id,
    intentId,
    kind,
    JSON.stringify(addresses),
    at,
    hash(choice),
    stamp
  )
}
export async function enqueue(
  db: DB,
  vault: Vault,
  input: Decision,
  authorized: boolean,
  now = Date.now
) {
  const choice = decision.parse(input)
  const { draft, intentId } = choice
  const { accountId } = draft
  context(db, accountId)
  const prior = replay(db, accountId, intentId, choice)
  if (prior) return prior
  if (!authorized) throw Error('POLICY')
  const p = await projection(db, vault, draft)
  return db
    .transaction(() => {
      const other = replay(db, accountId, intentId, choice)
      if (other) return other
      const { stamp, strict } = redeem(db, choice, p)
      if (
        db
          .prepare(
            "SELECT 1 FROM outbox WHERE account_id=? AND draft_id=? AND state IN ('undo','offline','ready','confirm','submitting') AND superseded=0"
          )
          .get(accountId, draft.id)
      )
        throw Error('CONFLICT')
      const approved = targets(p)
      const id = randomUUID(),
        at = now()
      const frozen: Frozen = { choice, stamp, strict, content: snapshot(p) }
      db.prepare(
        `INSERT INTO outbox(account_id,id,intent_id,draft_id,draft_revision,message_id_header,frozen_json,created_at,undo_until,state,active_intent) VALUES(?,?,?,?,?,?,?,?,?,'undo',?)`
      ).run(
        accountId,
        id,
        intentId,
        draft.id,
        draft.revision,
        '<' + id + '@relay.local>',
        JSON.stringify(frozen),
        at,
        at + (choice.undoSeconds ?? 5) * 1000,
        intentId
      )
      const insert = db.prepare("INSERT INTO outbox_recipients VALUES(?,?,?,?,'pending',NULL)")
      for (const { address, role } of approved) insert.run(accountId, id, address, role)
      record(
        db,
        { accountId, id },
        intentId,
        'send',
        approved.map((a) => a.address),
        at,
        choice,
        stamp
      )
      return view(db, { accountId, id })
    })
    .immediate()
}

export function list(db: DB, accountId?: string) {
  const rows = db
    .prepare(
      `SELECT account_id AS accountId,id FROM outbox WHERE (? IS NULL OR account_id=?)
 ORDER BY state IN ('undo','offline','confirm','submitting','ready') DESC,created_at DESC,rowid DESC`
    )
    .all(accountId ?? null, accountId ?? null) as Ref[]
  return { items: rows.map((ref) => view(db, ref)), incomplete: false }
}
function transition(db: DB, r: Row, state: Row['state'], offline: number | null = null) {
  if (
    !db
      .prepare(
        'UPDATE outbox SET state=?,offline_since=?,revision=revision+1 WHERE account_id=? AND id=? AND revision=? AND stopped_at IS NULL'
      )
      .run(state, offline, r.account_id, r.id, r.revision).changes
  )
    throw Error('CONFLICT')
}
function attemptCount(db: DB, r: Row) {
  return Number(
    db
      .prepare('SELECT count(*) FROM send_attempts WHERE account_id=? AND send_id=?')
      .pluck()
      .get(r.account_id, r.id)
  )
}
export function cancel(db: DB, v: Version, now = Date.now) {
  return db
    .transaction(() => {
      const r = row(db, v)
      const d = draftOf(r)
      if (
        r.revision !== v.revision ||
        !['undo', 'offline', 'confirm'].includes(r.state) ||
        (r.state === 'undo' && now() >= r.undo_until) ||
        attemptCount(db, r)
      )
        throw Error('CONFLICT')
      transition(db, r, 'cancelled')
      if (head(db, d) === d.revision) saveDraft(db, strip(loadDraft(db, d)!))
      return view(db, v)
    })
    .immediate()
}
type Intent = { approved_targets_json: string; context_hash: string; kind: string; confirmed_at: number }
function intent(db: DB, r: Row, id = r.active_intent) {
  const data = db
    .prepare('SELECT * FROM send_intents WHERE account_id=? AND send_id=? AND intent_id=?')
    .get(r.account_id, r.id, id) as Intent | undefined
  if (!data) throw Error('POLICY')
  return data
}
function validate(db: DB, r: Row, p: Projection) {
  const { stamp, profile } = context(db, r.account_id)
  const d = draftOf(r)
  requireSafeSource(db, loadDraft(db, d)!)
  if (
    !profile.identities.includes(p.envelope.identityId) ||
    stamp !== intent(db, r).context_hash ||
    head(db, d) !== d.revision ||
    hash(snapshot(p)) !== hash(frozen(r).content)
  )
    throw Error('POLICY')
}
function expired(start: number, now: number) {
  return (
    start > now ||
    now - start > 1800000 ||
    new Date(now).toDateString() !== new Date(start).toDateString()
  )
}
export async function advance(db: DB, vault: Vault, ref: Ref, online: boolean, now: number) {
  const before = row(db, ref)
  if (before.stopped_at !== null || !['undo', 'offline', 'ready'].includes(before.state)) return
  const since = before.offline_since ?? before.created_at
  if (before.state === 'undo' && now < before.undo_until && now >= before.created_at) return
  if (before.next_at !== null && before.next_at > now) return
  const waiting = before.state === 'offline'
  const undo = before.state === 'undo'
  if (
    db.prepare('SELECT disconnected FROM accounts WHERE id=?').pluck().get(ref.accountId) !== 0 ||
    (undo && expired(before.created_at, now)) ||
    (waiting && (expired(since, now) || (online && frozen(before).choice.onReconnect === 'ask')))
  ) {
    transition(db, before, 'confirm')
    return
  }
  if (!online) {
    if (!waiting) transition(db, before, 'offline', undo ? before.created_at : now)
    return
  }
  const p = await projection(db, vault, draftOf(before)).catch(() => undefined)
  const current = row(db, ref)
  if (current.revision !== before.revision) return
  try {
    if (!p) throw Error('STORAGE')
    validate(db, current, p)
  } catch {
    transition(db, current, 'confirm')
    return
  }
  if (before.state !== 'ready') transition(db, current, 'ready')
  return true
}

function sameSet(x: string[], y: string[]) {
  const allowed = new Set(y)
  return (
    x.length === y.length &&
    x.length > 0 &&
    allowed.size === x.length &&
    new Set(x).size === x.length &&
    x.every((a) => allowed.has(a))
  )
}
function verifyFailed(db: DB, r: Row, selected: string[]) {
  if (!selected.length || new Set(selected).size !== selected.length) throw Error('INPUT')
  for (const a of selected) {
    if (
      !db
        .prepare(
          `SELECT 1 FROM outbox_recipients WHERE account_id=? AND send_id=? AND address=? AND result='failed' AND json_extract(evidence_json,'$.result')='failed'`
        )
        .get(r.account_id, r.id, a)
    )
      throw Error('POLICY')
  }
}
export async function confirm(db: DB, vault: Vault, input: Retry, approval: string, now = Date.now) {
  const choice = retry.parse(input)
  const { accountId, intentId, action, recipientAddresses } = choice
  const existing = replay(db, accountId, intentId, choice)
  if (existing) return existing
  const p = await projection(db, vault, draftOf(row(db, choice)))
  return db
    .transaction(() => {
      const prior = replay(db, accountId, intentId, choice)
      if (prior) return prior
      const r = row(db, choice)
      if (r.superseded || !approval || r.revision !== choice.revision || r.stopped_at !== null)
        throw Error('CONFLICT')
      const d = draftOf(r)
      const plan = frozen(r)
      const risk = assess(db, d, p, plan.strict)
      if (
        risk.stamp !== approval ||
        risk.risks.some((r) => r.blocking) ||
        hash(snapshot(p)) !== hash(plan.content) ||
        head(db, d) !== d.revision
      )
        throw Error('POLICY')
      let addresses: string[]
      if (action === 'resume') {
        if (r.state !== 'confirm' || recipientAddresses) throw Error('POLICY')
        addresses = JSON.parse(intent(db, r).approved_targets_json)
        if (attemptCount(db, r)) verifyFailed(db, r, addresses)
      } else {
        if (!view(db, choice).retryable) throw Error('POLICY')
        if (
          !recipientAddresses ||
          !['partial', 'failed'].includes(r.state) ||
          context(db, accountId).provider === 'graph'
        )
          throw Error('POLICY')
        verifyFailed(db, r, recipientAddresses)
        addresses = recipientAddresses
      }
      record(db, choice, intentId, action, addresses, now(), choice, risk.stamp)
      db.prepare('UPDATE outbox SET active_intent=?,next_at=NULL WHERE account_id=? AND id=?').run(
        intentId,
        accountId,
        r.id
      )
      transition(db, r, 'ready')
      return view(db, choice)
    })
    .immediate()
}
export type Packet = { provider: string; from: string; to: string[]; raw: Buffer }
export type Outcome = {
  states: Map<string, Result>
  channel: 'smtp' | 'graph'
  code: number
  temporary: boolean
}
export type Transport = (packet: Packet) => Promise<Outcome>
export const localSubmit: Transport = async ({ provider, from, to, raw }) => {
  if (provider === 'graph') throw Error('UNSUPPORTED')
  return loopback(provider === 'gmail' ? 'gmail' : '163', from, to, raw)
}
function claim(db: DB, before: Row, p: Projection, requested: string[], now: number) {
  return db
    .transaction(() => {
      const account = before.account_id,
        id = before.id
      const r = row(db, { accountId: account, id })
      if (
        r.superseded ||
        r.state !== 'ready' ||
        r.stopped_at !== null ||
        r.revision !== before.revision ||
        (r.next_at && now < r.next_at)
      )
        throw Error('CONFLICT')
      validate(db, r, p)
      const ordinal = attemptCount(db, r) + 1
      const rows = db
        .prepare('SELECT address,recipient_type FROM outbox_recipients WHERE account_id=? AND send_id=?')
        .all(account, id) as { address: string; recipient_type: string }[]
      const full = targets(p)
      const all = full.map((a) => a.address)
      const approved: string[] = JSON.parse(intent(db, r).approved_targets_json)
      if (
        !sameSet(requested, approved) ||
        !sameSet(all, JSON.parse(intent(db, r, r.intent_id).approved_targets_json)) ||
        rows.length !== full.length ||
        !rows.every((a) => full.some((b) => a.address === b.address && a.recipient_type === b.role))
      )
        throw Error('POLICY')
      if (ordinal === 1) {
        if (!sameSet(all, requested)) throw Error('POLICY')
      } else verifyFailed(db, r, requested)
      db.prepare("INSERT INTO send_attempts VALUES(?,?,?,?,?,NULL,?,'claimed',NULL)").run(
        account,
        id,
        ordinal,
        r.active_intent,
        now,
        JSON.stringify(requested)
      )
      transition(db, r, 'submitting')
      return ordinal
    })
    .immediate()
}
export function aggregate(db: DB, ref: Ref): Send['state'] {
  const results = db
    .prepare('SELECT DISTINCT result FROM outbox_recipients WHERE account_id=? AND send_id=?')
    .pluck()
    .all(ref.accountId, ref.id)
  if (results.length > 1) return 'partial'
  return results[0] === 'accepted'
    ? 'accepted'
    : results[0] === 'failed'
      ? 'failed'
      : results[0] === 'bounced'
        ? 'partial'
        : 'unknown'
}
function finish(db: DB, r: Row, attempt: number, to: string[], outcome: Outcome, at: number) {
  db.transaction(() => {
    const { channel, code, states } = outcome
    const ref = { accountId: r.account_id, id: r.id }
    const current = row(db, ref)
    if (
      current.state !== 'submitting' ||
      current.stopped_at !== null ||
      attemptCount(db, current) !== attempt
    )
      throw Error('CONFLICT')
    const write = db.prepare(
      'UPDATE outbox_recipients SET result=?,evidence_json=? WHERE account_id=? AND send_id=? AND address=?'
    )
    const statuses = to.map((address) => {
      const result = channel === 'graph' ? 'unknown' : (states.get(address) ?? 'unknown')
      write.run(
        result,
        JSON.stringify({ attempt, channel, code, result, at }),
        ref.accountId,
        r.id,
        address
      )
      return { address, result }
    })
    db.prepare(
      "UPDATE send_attempts SET finished_at=?,phase='finished',response_json=? WHERE account_id=? AND send_id=? AND attempt=? AND finished_at IS NULL"
    ).run(at, JSON.stringify({ channel, code, statuses }), r.account_id, r.id, attempt)
    const state = channel === 'graph' && code === 202 ? 'accepted' : aggregate(db, ref)
    if (
      state === 'failed' &&
      outcome.temporary &&
      attempt < 3 &&
      statuses.every((s) => s.result === 'failed')
    ) {
      db.prepare('UPDATE outbox SET next_at=? WHERE account_id=? AND id=?').run(
        at + attempt * 30000,
        r.account_id,
        r.id
      )
      transition(db, current, 'ready')
    } else transition(db, current, state)
  }).immediate()
}
export async function submit(
  db: DB,
  vault: Vault,
  ref: Ref,
  options: { transport?: Transport; actual?: string[]; now?: () => number; online?: () => boolean } = {}
) {
  const r = row(db, ref)
  if (r.superseded || r.state !== 'ready' || r.stopped_at !== null) return view(db, ref)
  const now = options.now ?? Date.now
  const to: string[] = options.actual?.slice() ?? JSON.parse(intent(db, r).approved_targets_json)
  const provider = context(db, ref.accountId).provider
  const p = await projection(db, vault, draftOf(r))
  const raw = await mime(p, r.message_id_header, r.created_at)
  if (options.online && !options.online()) return view(db, ref)
  const attempt = claim(db, r, p, to, now())
  const outcome = await (options.transport ?? localSubmit)({
    provider,
    from: p.envelope.identityId,
    to: [...to],
    raw
  }).catch((): Outcome => ({
    channel: provider === 'graph' ? 'graph' : 'smtp',
    states: new Map(),
    code: 0,
    temporary: false
  }))
  finish(db, r, attempt, to, outcome, now())
  return view(db, ref)
}
