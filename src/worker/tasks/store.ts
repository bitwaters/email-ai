import { hash, type DB } from '../ai/gateway.ts'
import type { Proof, Task } from '../../shared/tasks.ts'
import { task } from '../../shared/tasks.ts'
import type { Letter } from './candidates.ts'
export type Work = Task & {
  key: string
  header?: string
  answer?: string
  thread: string
  code: string
  peer: string
  hidden?: boolean
  manual?: boolean
}
export type Overrides = {
  clearDue?: boolean
  patch?: Partial<Work>
  children?: string[]
  parents?: string[]
  independent?: boolean
  rejected?: boolean
}
export type Stored = { data: Work; edit: Overrides }
export function stored(db: DB, a: string) {
  const rows = db
    .prepare(
      'SELECT t.manual_json,e.after_json FROM todos t JOIN todo_events e ON e.account_id=t.account_id AND e.todo_id=t.id AND e.revision=t.revision WHERE t.account_id=?'
    )
    .all(a) as { manual_json: string; after_json: string }[]
  const map = new Map<string, Stored>()
  for (const r of rows) {
    const data = JSON.parse(r.after_json) as Work
    map.set(data.key, { data, edit: JSON.parse(r.manual_json) })
  }
  return map
}
export function makeWork(
  accountId: string,
  key: string,
  title: string,
  owner: string,
  at: number,
  code = '',
  thread = '',
  peer = ''
): Work {
  return {
    accountId,
    key,
    id: hash([accountId, key]),
    revision: 0,
    code,
    thread,
    peer,
    title,
    owner,
    updatedAt: at,
    status: 'pending',
    priority: 'normal',
    reason: '来信明确指派',
    commitment: false,
    needsReview: false,
    automatic: false,
    history: false,
    evidence: [],
    timeDetails: {}
  }
}
export function proof(m: Letter, quote: string, kind: Proof['kind'] = 'message', locator = 'b1'): Proof {
  return {
    source: { accountId: m.account_id, id: m.id, revision: m.revision },
    kind,
    quote: quote.slice(0, 4096),
    locator,
    at: m.sent_at ?? m.received_at
  }
}
export function addProof(t: Work, e: Proof) {
  if (
    !t.evidence.some(
      (v) => v.source.id === e.source.id && v.locator === e.locator && v.quote === e.quote
    )
  )
    t.evidence.push(e)
  t.updatedAt = Math.max(t.updatedAt, e.at)
}
export const view = (v: Work) => task.strip().parse(v)
export function write(
  db: DB,
  v: Work,
  prior: Stored | undefined,
  actor: string,
  kind: string,
  edit: Overrides = prior?.edit ?? {}
) {
  const before = prior?.data
  v.revision = before?.revision ?? 0
  const times = v.timeDetails
  v.dueAt = times.due?.at
  v.promisedAt = times.promised?.at
  v.followupAt = times.followup?.at
  v.snoozedUntil = times.snoozed?.at
  if (before && hash(before) === hash(v) && hash(edit) === hash(prior!.edit)) return v
  v.revision++
  view(v)
  const now = Date.now()
  db.prepare(
    `INSERT INTO todos VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(account_id,id) DO UPDATE SET title=excluded.title,owner=excluded.owner,status=excluded.status,priority=excluded.priority,
 commitment=excluded.commitment,needs_review=excluded.needs_review,due_at=excluded.due_at,promised_at=excluded.promised_at,
 time_detail_json=excluded.time_detail_json,followup_at=excluded.followup_at,snoozed_until=excluded.snoozed_until,resolved_at=excluded.resolved_at,
 manual_json=excluded.manual_json,revision=excluded.revision,updated_at=excluded.updated_at`
  ).run(
    v.accountId,
    v.id,
    v.key,
    v.title,
    v.owner,
    v.status,
    v.priority,
    +v.commitment,
    +v.needsReview,
    v.dueAt ?? null,
    v.promisedAt ?? null,
    JSON.stringify(times),
    v.followupAt ?? null,
    v.snoozedUntil ?? null,
    v.status === 'done' ? v.updatedAt : null,
    JSON.stringify(edit),
    v.revision,
    v.updatedAt
  )
  db.prepare('INSERT INTO todo_events VALUES(?,?,?,?,?,?,?,?,?,?)').run(
    v.accountId,
    v.id,
    v.revision,
    actor,
    kind,
    now,
    before ? JSON.stringify(before) : null,
    JSON.stringify(v),
    JSON.stringify(v.evidence),
    hash([actor, v.id, v.revision, v.evidence])
  )
  return v
}
