import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Vault } from '../storage/database.ts'
import { loadDraft, head } from './drafts.ts'
import { project, type Projection, type Node } from './projection.ts'
import type { Ref } from '../../shared/messages.ts'
type DB = Database.Database
type Link = {
  account_id: string
  draft_id: string
  remote_id: string
  baseline: number
  revision: number
  state: string
}
type Version = Ref & { revision: number }
export function cloudDrafts(db: DB, vault: Vault, server = db) {
  let online = true
  const option = db.prepare('SELECT automatic FROM draft_policy WHERE account_id=?').pluck()
  const link = db.prepare('SELECT * FROM draft_links WHERE account_id=? AND draft_id=?')
  const read = server.prepare('SELECT version,body FROM simulated_drafts WHERE account_id=? AND id=?')
  const find = (ref: Ref) => link.get(ref.accountId, ref.id) as Link | undefined
  const remote = (row: Link) =>
    read.get(row.account_id, row.remote_id) as { version: number; body: string } | undefined
  const automatic = (accountId: string) => option.get(accountId) === 1
  const connected = (v: Ref) =>
    online && !!db.prepare('SELECT 1 FROM accounts WHERE id=? AND disconnected=0').get(v.accountId)
  const mark = db.prepare(
    'UPDATE draft_links SET state=? WHERE account_id=? AND draft_id=? AND revision=?'
  )
  function status(v: Ref) {
    const row = find(v)
    let other = ''
    if (row?.state === 'conflict') {
      const raw = remote(row)
      if (raw) {
        const variant = JSON.parse(raw.body) as Projection
        const extract = (n: Node): string => n.text ?? n.content?.map(extract).join(' ') ?? ''
        other = variant.envelope.subject + '\n' + extract(variant.doc).slice(0, 4000)
      }
    }
    return {
      automatic: automatic(v.accountId),
      state: row?.state === 'synced' && row.revision !== head(db, v) ? 'local' : (row?.state ?? 'local'),
      other
    }
  }
  function configure(accountId: string, value: boolean) {
    db.prepare(
      'INSERT INTO draft_policy VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET automatic=excluded.automatic'
    ).run(accountId, +value)
    if (!value)
      db.prepare(
        "UPDATE draft_links SET state='local' WHERE account_id=? AND state IN ('queued','failed')"
      ).run(accountId)
  }
  const busy = new Set<string>()
  async function sync(v: Version, keepBoth = false, auto = false) {
    const { accountId, id, revision } = v
    if (!revision || head(db, v) !== revision) throw Error('CONFLICT')
    if (auto && !automatic(accountId)) return status(v)
    const current = find(v)
    if (keepBoth && current?.state !== 'conflict') throw Error('POLICY')
    if (!keepBoth && current?.state === 'conflict') return status(v)
    if (keepBoth && !connected(v)) throw Error('NETWORK')
    const rid = keepBoth ? randomUUID() : (current?.remote_id ?? randomUUID())
    const base = keepBoth ? 0 : (current?.baseline ?? 0)
    db.prepare('INSERT OR REPLACE INTO draft_links VALUES(?,?,?,?,?,?)').run(
      accountId,
      id,
      rid,
      base,
      revision,
      'queued'
    )
    const key = accountId + '/' + id
    if (busy.has(key) || !connected(v)) return status(v)
    busy.add(key)
    try {
      const draft = loadDraft(db, v)
      if (!draft) throw Error('POLICY')
      const body = JSON.stringify(await project(db, vault, draft))
      const now = find(v)
      if (
        !now ||
        now.state !== 'queued' ||
        !connected(v) ||
        now.revision !== revision ||
        head(db, v) !== revision
      )
        return status(v)
      const result = db.transaction(() => {
        const previous = remote(now)
        if (previous?.body === body) return previous.version
        if ((previous?.version ?? 0) !== now.baseline) return 0
        const wrote =
          base === 0
            ? server
                .prepare('INSERT OR IGNORE INTO simulated_drafts VALUES(?,?,1,?)')
                .run(accountId, rid, body)
            : server
                .prepare(
                  'UPDATE simulated_drafts SET body=?,version=version+1 WHERE account_id=? AND id=? AND version=?'
                )
                .run(body, accountId, rid, base)
        return wrote.changes ? base + 1 : 0
      })()
      db.prepare(
        'UPDATE draft_links SET baseline=?,state=? WHERE account_id=? AND draft_id=? AND revision=?'
      ).run(result || base, result ? 'synced' : 'conflict', accountId, id, revision)
    } catch {
      mark.run('failed', accountId, id, revision)
    } finally {
      busy.delete(key)
      const fresh = find(v)
      if (fresh?.state === 'queued' && fresh.revision !== revision && connected(v))
        void sync({ ...v, revision: fresh.revision }).catch(() => {})
    }
    return status(v)
  }
  async function resume(value: boolean) {
    online = value
    if (!online) return
    for (const row of db.prepare("SELECT * FROM draft_links WHERE state='queued'").all() as Link[]) {
      const v = { accountId: row.account_id, id: row.draft_id, revision: row.revision }
      if (head(db, v) === v.revision && connected(v)) await sync(v)
      else if (head(db, v) !== v.revision) mark.run('local', v.accountId, v.id, v.revision)
    }
  }
  return { sync, configure, resume, status, automatic }
}
