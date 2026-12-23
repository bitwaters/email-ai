import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rename, lstat } from 'node:fs/promises'
import type Database from 'better-sqlite3'
import { openDatabase, type Vault } from './database.ts'
import { manifest, verifyPoint, verified, restorePoint } from './daily.ts'
import { publish, digest } from './objects.ts'
import { records, change, pick } from '../ai/memory.ts'
import { policy, setPolicy } from '../ai/access.ts'
import { config } from '../ai/budget.ts'
type DB = Database.Database
type Scope = 'full' | 'memory' | 'attachments'
type Info = Awaited<ReturnType<typeof manifest>>
export const openArchive = (v: Vault, readonly = true) =>
  openDatabase({ ...v, readonly, fresh: false }, 'core', '', undefined, Array(15).fill(''))
function sharedAccounts(source: DB, db: DB) {
  const all = source.prepare('SELECT id,address,provider FROM accounts').all() as {
    id: string
    address: string
    provider: string
  }[]
  return all
    .filter((a) =>
      db
        .prepare('SELECT 1 FROM accounts WHERE id=? AND address=? AND provider=?')
        .get(a.id, a.address, a.provider)
    )
    .map((a) => a.id)
}
function memoryMerge(source: DB, db: DB, apply: boolean) {
  let conflicts = 0,
    added = 0
  const seen = new Set<string>()
  const state = []
  for (const a of sharedAccounts(source, db)) {
    const auth = policy(db, a)
    state.push([
      a,
      auth.stamp,
      auth.config,
      auth.global,
      db
        .prepare(
          'SELECT id,revision,state FROM memories WHERE account_id=? OR account_id IS NULL ORDER BY id,revision'
        )
        .all(a)
    ])
    for (const n of records(source, a)) {
      if (seen.has(n.id) || n.state !== 'confirmed') continue
      seen.add(n.id)
      const row = db
        .prepare(
          'SELECT revision,state,content_json FROM memories WHERE id=? ORDER BY revision DESC LIMIT 1'
        )
        .get(n.id) as { revision: number; state: string; content_json: string } | undefined
      if (row) {
        if (
          row.revision !== n.revision ||
          row.state !== n.state ||
          JSON.parse(row.content_json).text !== n.text
        )
          conflicts++
        continue
      }
      if (
        !auth.active ||
        !auth.config.memory ||
        auth.config.disabledMemory.includes(n.category) ||
        n.scope === 'global' ||
        n.source
      ) {
        conflicts++
        continue
      }
      if (
        records(db, a).some((x) => x.category === n.category && x.name === n.name && x.text === n.text)
      )
        continue
      if (apply)
        change(
          db,
          { accountId: a, action: 'save', item: { ...pick(n), localOnly: true } },
          false,
          'import'
        )
      added++
    }
  }
  return { conflicts, added, stamp: digest(Buffer.from(JSON.stringify(state))) }
}
async function missingFiles(source: DB, db: DB, v: Vault, files: Info['files']) {
  const accounts = new Set(sharedAccounts(source, db))
  const repair = []
  for (const f of files) {
    if (
      !accounts.has(f.account_id) ||
      !db
        .prepare('SELECT 1 FROM blobs WHERE account_id=? AND object_key=? AND digest=? AND size_bytes=?')
        .get(f.account_id, f.object_key, f.digest, f.size_bytes)
    )
      continue
    try {
      await verified(v, f)
    } catch {
      repair.push(f)
    }
  }
  return repair
}
async function repairFiles(root: Vault, local: Vault, files: Info['files']) {
  for (const ref of files) {
    const path = join(local.dir, 'objects', ref.object_key)
    const bytes = await verified(root, ref)
    const damaged = path + '.damaged-' + randomUUID()
    let moved = false
    try {
      if ((await lstat(path)).isFile()) {
        await rename(path, damaged)
        moved = true
      } else throw Error('STORAGE')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    try {
      await publish(local, ref.account_id, bytes, ref.object_key)
      await verified(local, ref)
    } catch (e) {
      if (moved) await rename(damaged, path)
      throw e
    }
  }
}
export async function planRestore(
  root: Vault,
  id: string,
  scope: Scope,
  current?: Vault,
  openCurrent?: (v: Vault) => Promise<DB>
) {
  const info = await verifyPoint(root, id)
  if (info.schema !== 16 && (!openCurrent || scope !== 'full')) throw Error('UNSUPPORTED')
  const preview = async (apply: boolean) => {
    const source = openDatabase(
      { ...root, dir: join(root.dir, id), fresh: false, readonly: true },
      'core',
      '',
      undefined,
      Array(info.schema - 1).fill('')
    )
    try {
      if (scope === 'full') {
        // Pre-0.8 daily backups have no separate analysis archive. Missing
        // required tables must still fail validation.
        const archived = source
          .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archived_analysis'")
          .get()
        const tables = [
          'messages',
          'drafts',
          ...(info.schema >= 16 ? ['todos'] : []),
          'memories',
          ...(archived ? ['archived_analysis'] : [])
        ]
        const counts = ['messages', 'drafts', 'todos', 'memories', 'archived_analysis'].map((table) =>
          !tables.includes(table)
            ? 0
            : source
                .prepare('SELECT count(*) FROM ' + table)
                .pluck()
                .get()
        )
        return { conflicts: 0, added: info.files.length, stamp: JSON.stringify(counts), counts }
      }
      if (!current) throw Error('STORAGE')
      const db = openArchive(current, !apply)
      try {
        if (scope === 'memory') return db.transaction(() => memoryMerge(source, db, apply))()
        const repair = await missingFiles(source, db, current, info.files)
        if (apply) await repairFiles(root, current, repair)
        return { conflicts: 0, added: repair.length, stamp: JSON.stringify(repair) }
      } finally {
        db.close()
      }
    } finally {
      source.close()
    }
  }
  const first = await preview(false)
  const planId = randomUUID()
  const expires = Date.now() + 300000
  let used = false
  const counts = 'counts' in first ? first.counts : undefined
  return {
    summary: {
      planId,
      scope,
      snapshotAt: info.at,
      omittedCache: info.omitted,
      missing: info.missing,
      files: info.files.length,
      conflicts: first.conflicts,
      added: first.added,
      counts
    },
    async apply(token: string, target?: Vault) {
      if (used || token !== planId || Date.now() > expires) throw Error('CONFLICT')
      used = true
      const now = await verifyPoint(root, id)
      if (JSON.stringify(now) !== JSON.stringify(info) || (await preview(false)).stamp !== first.stamp)
        throw Error('CONFLICT')
      if (scope !== 'full') {
        await preview(true)
        return
      }
      if (!target) throw Error('INPUT')
      await restorePoint(root, id, target)
      const restored = openCurrent ? await openCurrent(target) : openArchive(target, false)
      try {
        restored
          .prepare("INSERT OR REPLACE INTO settings VALUES('budget-review',?,1)")
          .run(String(Math.min(config(restored).reviewAt ?? info.at, info.at)))
        if (current) {
          let live: DB | undefined
          try {
            live = openArchive(current)
          } catch {
            /* an unreadable core cannot supply newer evidence */
          }
          if (live)
            try {
              reconcile(restored, live)
            } finally {
              live.close()
            }
        }
        if (
          restored.pragma('integrity_check', { simple: true }) !== 'ok' ||
          (restored.pragma('foreign_key_check') as unknown[]).length
        )
          throw Error('STORAGE')
      } finally {
        restored.close()
      }
    }
  }
}

// A ledger comes only from an unlocked, trusted profile. Reconciliation itself
// never clears the review gate, even if the latest totals are available.
export function reconcile(db: DB, newer: DB) {
  db.transaction(() => {
    const pair = sharedAccounts(db, newer)
    for (const a of pair) {
      const latest = policy(newer, a),
        old = policy(db, a)
      setPolicy(
        db,
        a,
        {
          enabled: false,
          automatic: false,
          vector: false,
          initial: false,
          providers: [],
          allowParts: [],
          memory: latest.config.memory && old.config.memory,
          strict: latest.config.strict || old.config.strict,
          disabledMemory: [...new Set([...latest.config.disabledMemory, ...old.config.disabledMemory])],
          restrictions: [...old.config.restrictions, ...latest.config.restrictions, ...latest.global]
        },
        false
      )
      const rows = newer
        .prepare("SELECT * FROM ai_usage WHERE account_id=? AND state!='held'")
        .all(a) as Record<string, string | number | null>[]
      const insert =
        db.prepare(`INSERT INTO ai_usage VALUES(@id,@account_id,@job_id,@at,@provider,@model,@kind,@budget_day,@currency,@pricing_json,@tokens_json,@reserved_micro,@cost_micro,@state,@data_classes_json)
 ON CONFLICT(id) DO UPDATE SET state=excluded.state,cost_micro=excluded.cost_micro,tokens_json=excluded.tokens_json WHERE ai_usage.account_id=excluded.account_id AND ai_usage.state='unknown' AND excluded.state='settled'`)
      for (const r of rows) insert.run({ ...r, state: r.state === 'calling' ? 'unknown' : r.state })
      const stopped = newer
        .prepare('SELECT id,stopped_at FROM outbox WHERE account_id=? AND stopped_at IS NOT NULL')
        .all(a) as { id: string; stopped_at: number }[]
      for (const s of stopped)
        db.prepare(
          "UPDATE outbox SET stopped_at=? WHERE account_id=? AND id=? AND stopped_at IS NULL AND state IN ('unknown','partial','accepted','failed')"
        ).run(s.stopped_at, a, s.id)
    }
  })()
}
