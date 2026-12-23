import { randomUUID } from 'node:crypto'
import { entry, note, type Note, type Entry, type Change } from '../../shared/ai.ts'
import { policy, requireAllowed, source, sensitive } from './access.ts'
import { hash, type DB } from './gateway.ts'
type Auth = ReturnType<typeof policy>
type Row = {
  id: string
  revision: number
  category: string
  content_json: string
  scope_json: string
  state: string
  evidence_json: string
  policy_json: string
  updated_at: number
  valid_to: number | null
}
type Session = { account: string; record: Note }
const sessions = new WeakMap<DB, Map<string, Session>>()
const latest = `SELECT m.* FROM memories m WHERE (account_id=? OR account_id IS NULL)
 AND revision=(SELECT max(x.revision) FROM memories x WHERE x.id=m.id)`
function unpack(r: Row): Note {
  const scope = JSON.parse(r.scope_json),
    data = JSON.parse(r.content_json),
    evidence = JSON.parse(r.evidence_json)
  return note.parse({
    ...scope,
    ...data,
    id: r.id,
    category: r.category,
    state: r.state,
    revision: r.revision,
    at: r.updated_at,
    ...JSON.parse(r.policy_json),
    ...(r.valid_to ? { until: r.valid_to } : {}),
    source: evidence.source
  })
}
function append(db: DB, account: string, v: Note) {
  const n = note.parse(v)
  if (n.category === 'session') {
    const items = sessions.get(db) ?? new Map<string, Session>()
    sessions.set(db, items)
    if (n.state === 'deleted') items.delete(n.id)
    else items.set(n.id, { account, record: n })
    return n
  }
  const lifetime = ['decision', 'progress', 'project', 'contact'].includes(n.category)
    ? 'fact'
    : 'preference'
  db.prepare('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    n.id,
    n.revision,
    n.scope === 'global' ? null : account,
    n.category,
    lifetime,
    JSON.stringify({ scope: n.scope, name: n.name }),
    JSON.stringify({ text: n.text, origin: n.origin }),
    JSON.stringify({ source: n.source }),
    JSON.stringify({ localOnly: n.localOnly }),
    n.state,
    n.at,
    n.until ?? null,
    n.at
  )
  if (n.state === 'deleted')
    db.prepare('DELETE FROM memories WHERE id=? AND revision<?').run(n.id, n.revision)
  if (n.scope === 'global') db.exec('DELETE FROM ai_results')
  else db.prepare('DELETE FROM ai_results WHERE account_id=?').run(account)
  return n
}
function availability(db: DB, account: string, n: Note, auth: Auth, local = true): Note {
  if (n.state === 'deleted' || n.state === 'rejected' || n.state === 'expired') return n
  if (n.until && n.until <= Date.now()) return { ...n, state: 'expired' }
  if (n.source)
    try {
      source(db, account, n.source.id, n.source.revision, auth, local)
    } catch {
      return { ...n, state: 'suspended' }
    }
  return n
}
export function records(db: DB, account: string) {
  const auth = policy(db, account)
  const rows = db
    .prepare(latest + " AND state NOT IN ('deleted','rejected') ORDER BY updated_at DESC")
    .all(account) as Row[]
  const transient = [...(sessions.get(db)?.values() ?? [])]
    .filter((s) => s.account === account)
    .map((s) => s.record)
  return [...transient, ...rows.map(unpack)].map((n) => availability(db, account, n, auth))
}
export function history(db: DB, account: string, id: string) {
  const session = sessions.get(db)?.get(id)
  if (session) return session.account === account ? [session.record] : []
  const rows = db
    .prepare(
      'SELECT * FROM memories WHERE id=? AND (account_id=? OR account_id IS NULL) ORDER BY revision DESC'
    )
    .all(id, account) as Row[]
  if (!rows[0] || rows[0].state === 'deleted') return []
  return rows.map(unpack)
}
function verify(db: DB, account: string, input: Entry, auth: Auth) {
  const v = entry.parse(input)
  requireAllowed(!v.until || v.until > Date.now())
  if (v.scope === 'global')
    requireAllowed(!v.source && ['style', 'term'].includes(v.category) && !sensitive.test(v.text))
  if (v.scope === 'contact' || v.scope === 'project' || v.scope === 'session') requireAllowed(v.name)
  else requireAllowed(!v.name)
  if (v.category === 'project') requireAllowed(v.scope === 'project')
  if (v.category === 'contact') requireAllowed(['contact', 'project'].includes(v.scope))
  if (v.category === 'session' || v.scope === 'session')
    requireAllowed(v.category === 'session' && v.scope === 'session')
  if (v.source) {
    const from = source(db, account, v.source.id, v.source.revision, auth, true)
    if (v.scope === 'contact') requireAllowed(v.name.toLowerCase() === from.sender.toLowerCase())
    if (v.scope === 'project') requireAllowed(v.name === JSON.parse(from.policy_json).project)
  }
  if (/已批准|已获批|正式批准|approved/i.test(v.text)) {
    requireAllowed(v.source)
    const original = source(db, account, v.source.id, v.source.revision, auth, true)
    requireAllowed(
      original.clean_text.includes(v.text) && !/未批准|待确认|未获批|not approved/i.test(v.text)
    )
  }
  return v
}
const important = (n: Entry) =>
  !!n.source ||
  sensitive.test(n.text) ||
  /批准|职责|付款|承诺|保证|生效|approve|promise/i.test(n.text) ||
  !['style', 'term', 'session'].includes(n.category)
function writeAllowed(auth: Auth, n: Entry) {
  requireAllowed(auth.active && auth.config.memory && !auth.config.disabledMemory.includes(n.category))
}
export function change(db: DB, request: Change, confirmed = false, origin: Note['origin'] = 'user') {
  const { accountId: a, action } = request
  requireAllowed(!request.noWrite && !request.temporary)
  const auth = policy(db, a)
  return db
    .transaction(() => {
      const at = Date.now()
      if (request.action === 'save') {
        const item = verify(db, a, request.item, auth)
        writeAllowed(auth, item)
        if (origin === 'mail') requireAllowed(item.source)
        if (item.source && item.category === 'session') throw Error('POLICY')
        if (origin !== 'user' && origin !== 'import') requireAllowed(item.scope !== 'global')
        const pending = origin !== 'user' || important(item)
        const match = records(db, a).find(
          (n) =>
            n.text === item.text &&
            n.scope === item.scope &&
            n.name === item.name &&
            n.category === item.category &&
            n.state === 'pending'
        )
        if (match && pending) return match
        return append(db, a, {
          ...item,
          id: randomUUID(),
          at,
          revision: 1,
          origin,
          state: pending ? 'pending' : 'confirmed'
        })
      }
      const versions = history(db, a, request.target.id)
      const current = versions[0]
      if (!current || current.revision !== request.target.revision) throw Error('CONFLICT')
      const n = { ...current, revision: current.revision + 1, at }
      if (action === 'delete') {
        requireAllowed(confirmed)
        return append(db, a, { ...n, text: '已删除', state: 'deleted', source: undefined })
      }
      if (action === 'reject' || action === 'expire') {
        requireAllowed(action === 'expire' || current.state === 'pending')
        return append(db, a, { ...n, state: action === 'reject' ? 'rejected' : 'expired' })
      }
      writeAllowed(auth, n)
      if (request.action === 'rollback') {
        requireAllowed(confirmed)
        const old = versions.find((v) => v.revision === request.to)
        requireAllowed(old && old.revision < current.revision && old.state === 'confirmed')
        verify(db, a, pick(old), auth)
        return append(db, a, { ...old, at, revision: n.revision, state: 'confirmed' })
      }
      if (request.action === 'correct') {
        const next = { ...n, text: request.text }
        verify(db, a, pick(next), auth)
        return append(db, a, {
          ...next,
          state: important(next) || current.state !== 'confirmed' ? 'pending' : 'confirmed'
        })
      }
      requireAllowed(action === 'confirm' && confirmed && current.state === 'pending')
      verify(db, a, pick(n), auth)
      return append(db, a, { ...n, state: 'confirmed' })
    })
    .immediate()
}
export function pick(n: Note): Entry {
  const { category, scope, name, text, source, localOnly, until } = n
  return { category, scope, name, text, source, localOnly, until }
}
export function rememberBehavior(
  db: DB,
  a: string,
  item: Entry,
  repeats: number,
  options: { noWrite?: boolean; temporary?: boolean } = {}
) {
  if (repeats < 2 || options.noWrite || options.temporary) return
  return change(db, { accountId: a, action: 'save', item }, false, 'behavior')
}
export function revokeSessions(db: DB, account: string) {
  const all = sessions.get(db)
  if (all) for (const [k, s] of all) if (s.account === account) all.delete(k)
}
export function fingerprint(db: DB, account: string) {
  return hash(records(db, account).map((n) => [n.id, n.revision, n.state]))
}

type Options = {
  source?: Entry['source']
  session?: string
  noRead?: boolean
  noWrite?: boolean
  temporary?: boolean
}
export function preview(db: DB, account: string, options: Options, local: boolean) {
  if (options.noRead) return []
  const auth = policy(db, account)
  if (!auth.active || !auth.config.memory || (!local && (!auth.cloud || auth.config.preset === 'local')))
    return []
  const ref = options.source
  const input = ref ? source(db, account, ref.id, ref.revision, auth, local) : undefined
  const eligible = records(db, account).filter((n) => {
    if (n.state !== 'confirmed' || auth.config.disabledMemory.includes(n.category)) return false
    if (!local && (n.localOnly || sensitive.test(n.text) || n.category === 'session')) return false
    if (availability(db, account, n, auth, local).state !== 'confirmed') return false
    if (n.scope === 'contact' && input?.sender.toLowerCase() !== n.name.toLowerCase()) return false
    if (n.scope === 'project' && (!input || JSON.parse(input.policy_json).project !== n.name))
      return false
    if (n.scope === 'session' && n.name !== options.session) return false
    if (n.source && n.source.id !== ref?.id && n.scope === 'account') return false
    return true
  })
  // Competing decisions in the same scope require a human resolution.
  return eligible
    .filter(
      (n) =>
        !['decision', 'progress'].includes(n.category) ||
        !eligible.some(
          (m) =>
            m.category === n.category && m.scope === n.scope && m.name === n.name && m.text !== n.text
        )
    )
    .slice(0, 16)
}
