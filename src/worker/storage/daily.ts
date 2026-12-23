import { recoverBilling } from '../ai/budget.ts'
import { randomUUID, createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, rename, rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { derive, openDatabase, type Vault } from './database.ts'
import { readObject, publish, digest, discard } from './objects.ts'
import { recoverQueue } from '../writing/resume.ts'
import { z } from 'zod'
import app from '../../../package.json' with { type: 'json' }
type DB = Database.Database
const schema = 16
type ObjectRef = { account_id: string; object_key: string; digest: string; size_bytes: number }
type Manifest = {
  format: number
  app: string
  schema: number
  id: string
  at: number
  database: string
  files: ObjectRef[]
  added: number
  omitted: number
  missing: number
}
const absent = async (path: string) =>
  !(await lstat(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return undefined
  }))
const placement = (root: Vault, id: string): Vault => ({
  dir: join(root.dir, z.uuid().parse(id)),
  key: root.key,
  fresh: false
})
async function checksum(dir: string) {
  const h = createHash('sha256')
  for await (const b of createReadStream(join(dir, 'core.db'))) h.update(b)
  return h.digest('hex')
}
function refs(db: DB) {
  if (
    db.pragma('integrity_check', { simple: true }) !== 'ok' ||
    (db.pragma('foreign_key_check') as unknown[]).length ||
    db.prepare("SELECT 1 FROM attachments WHERE blob_id IS NULL AND state='available'").get()
  )
    throw Error('INCOMPLETE')
  return db
    .prepare('SELECT account_id,object_key,digest,size_bytes FROM blobs ORDER BY object_key')
    .all() as ObjectRef[]
}
function sanitized(db: DB) {
  const missing = Number(
    db.prepare('SELECT count(*) FROM attachments WHERE blob_id IS NULL').pluck().get()
  )
  db.exec(`DELETE FROM backup_points;
 DELETE FROM object_cleanup;
 DELETE FROM account_capabilities;

 DELETE FROM draft_policy;
 UPDATE draft_links SET state='local' WHERE state IN ('queued','failed');
 UPDATE pending_operations SET state='checking' WHERE state NOT IN ('done','superseded');
 CREATE TEMP TABLE optional_files AS
 SELECT b.account_id,b.id FROM blobs b JOIN accounts c ON b.account_id=c.id
 WHERE b.retention='cache' AND c.storage!='full' AND c.retention='sync'
 AND NOT EXISTS(SELECT 1 FROM draft_attachments d WHERE d.account_id=b.account_id AND d.blob_id=b.id)
 AND NOT EXISTS(SELECT 1 FROM attachments a JOIN messages m ON m.account_id=a.account_id AND m.id=a.message_id
 WHERE a.account_id=b.account_id AND a.blob_id=b.id AND
 (m.keep_local=1 OR m.local_archived=1 OR a.state!='available' OR json_extract(m.policy_json,'$.remoteGone')=1
 OR NOT EXISTS(SELECT 1 FROM current_locations l WHERE l.account_id=m.account_id AND l.message_id=m.id)));
 UPDATE attachments SET blob_id=NULL,state='remote',extraction_json=NULL WHERE (account_id,blob_id) IN (SELECT * FROM optional_files);`)
  const omitted = db
    .prepare('DELETE FROM blobs WHERE (account_id,id) IN (SELECT * FROM optional_files)')
    .run().changes
  db.exec('UPDATE accounts SET secret_ref=NULL,disconnected=1,cloud_ai=0')
  if (Number(db.pragma('user_version', { simple: true })) >= 15) {
    // Analysis used as a record survives separately from the evictable cache.
    db.exec(`DELETE FROM settings WHERE key='external-target';
 CREATE TABLE IF NOT EXISTS archived_analysis(account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,kind TEXT,cache_key TEXT,source_json TEXT,language TEXT,result_json TEXT,created_at INTEGER,PRIMARY KEY(account_id,kind,cache_key));
 INSERT OR REPLACE INTO archived_analysis SELECT * FROM ai_results WHERE kind='analysis'`)
    recoverBilling(db, true)
  }
  recoverQueue(db, true)
  db.prepare(
    "UPDATE outbox SET superseded=1 WHERE state IN ('failed','partial') AND stopped_at IS NULL AND EXISTS(SELECT 1 FROM outbox_recipients r WHERE r.account_id=outbox.account_id AND r.send_id=outbox.id AND r.result='failed')"
  ).run()
  return { missing, omitted }
}
// SQLCipher exports from one consistent read transaction into a newly keyed,
// unpublished directory. After export this connection touches the copy only.
export function exportEncrypted(source: Vault, target: Vault, schema = 16, sanitize = true) {
  let db = openDatabase({ ...target, fresh: true }, 'core', '')
  const key = derive(source.key, 'core')
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=OFF')
    db.prepare('ATTACH DATABASE ? AS origin KEY ?').run(
      join(source.dir, 'core.db'),
      "x'" + key.toString('hex') + "'"
    )
    if (
      db.pragma('origin.user_version', { simple: true }) !== schema ||
      Number(db.pragma('origin.cipher_status', { simple: true })) !== 1
    )
      throw Error('UNSUPPORTED')
    db.transaction(() => {
      db.exec("SELECT sqlcipher_export('main','origin')")
    })()
    db.exec('DETACH DATABASE origin;PRAGMA foreign_keys=ON;PRAGMA user_version=' + schema)
    // SQLCipher writes views and triggers into sqlite_schema directly. Reload
    // the catalog before using views or depending on any trigger.
    db.close()
    db = openDatabase({ ...target, fresh: false }, 'core', '', undefined, Array(schema - 1).fill(''))
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL')
    const counts = sanitize ? db.transaction(() => sanitized(db))() : { missing: 0, omitted: 0 }
    return { ...counts, files: refs(db) }
  } finally {
    if (db.open) db.close()
    key.fill(0)
  }
}
export async function verified(v: Vault, ref: ObjectRef) {
  try {
    const bytes = await readObject(v, ref.account_id, ref.object_key)
    if (digest(bytes) !== ref.digest || bytes.length !== ref.size_bytes) throw Error('INCOMPLETE')
    return bytes
  } catch {
    throw Error('INCOMPLETE:' + ref.object_key)
  }
}
export async function manifest(root: Vault, id: string) {
  const point = placement(root, id)
  const info = JSON.parse((await readObject(point, 'manifest', id)).toString('utf8')) as Manifest
  if (info.id !== id || info.format !== 1 || ![14, 15, schema].includes(info.schema))
    throw Error('UNSUPPORTED')
  return info
}
async function validate(root: Vault, point: Vault, info: Manifest) {
  if ((await checksum(point.dir)) !== info.database) throw Error('INCOMPLETE')
  const db = openDatabase(
    { ...point, readonly: true },
    'core',
    '',
    undefined,
    Array(info.schema - 1).fill('')
  )
  try {
    if (JSON.stringify(refs(db)) !== JSON.stringify(info.files)) throw Error('INCOMPLETE')
  } finally {
    db.close()
  }
  for (const f of info.files) await verified(root, f)
  return info
}
export async function verifyPoint(root: Vault, id: string) {
  return validate(root, placement(root, id), await manifest(root, id))
}
export async function restorePoint(root: Vault, id: string, target: Vault) {
  if (!(await absent(target.dir))) throw Error('CONFLICT')
  const info = await verifyPoint(root, id)
  const stage = { ...target, dir: target.dir + '.' + randomUUID() + '.partial' }
  await mkdir(stage.dir, { mode: 0o700 })
  const copy = exportEncrypted(placement(root, id), stage, info.schema)
  if (JSON.stringify(copy.files) !== JSON.stringify(info.files)) throw Error('INCOMPLETE')
  for (const f of copy.files) {
    await publish(stage, f.account_id, await verified(root, f), f.object_key)
    await verified(stage, f)
  }
  if (!(await absent(target.dir)) || (await checksum(placement(root, id).dir)) !== info.database)
    throw Error('CONFLICT')
  await rename(stage.dir, target.dir)
  return info
}
type Point = { id: string; at: number; verified: number; state: string; manifest_ref: string | null }
export function daily(
  db: DB,
  source: Vault,
  root: Vault = {
    dir: join(source.dir, 'recovery-points'),
    key: derive(source.key, 'recovery-points'),
    fresh: false
  },
  external?: { id: string; progress?: (fraction: number) => Promise<void> }
) {
  let busy = false
  const points = () =>
    db
      .prepare(
        "SELECT id,snapshot_at AS at,verified_at AS verified,state,manifest_ref FROM backup_points WHERE kind='local' ORDER BY snapshot_at DESC,rowid DESC"
      )
      .all() as Point[]
  if (!external) db.exec("UPDATE backup_points SET pinned=0,state='interrupted' WHERE state='building'")
  function list() {
    return points()
      .slice(0, 5)
      .map((p) => ({
        id: p.id,
        at: p.at,
        verified: !!p.verified,
        protected: false,
        coverage: p.manifest_ref ? (JSON.parse(p.manifest_ref) as string[]) : ['上次未完成，请重试']
      }))
  }
  async function prune() {
    const all = points().filter((p) => p.state === 'verified')
    if (all.length <= 3) return
    const keep = new Set<string>()
    for (const p of all.slice(0, 3))
      for (const f of (await manifest(root, p.id)).files) keep.add(f.object_key)
    for (const old of all.slice(3)) {
      const expired = await manifest(root, old.id)
      db.prepare('DELETE FROM backup_points WHERE id=?').run(old.id)
      await rm(placement(root, old.id).dir, { recursive: true, force: true })
      for (const f of expired.files) if (!keep.has(f.object_key)) await discard(root, f.object_key)
    }
  }
  async function take(at = Date.now(), onPinned?: () => void) {
    if (busy) throw Error('CONFLICT')
    busy = true
    const id = randomUUID()
    try {
      db.prepare("INSERT INTO backup_points VALUES(?,?,?,?,NULL,'building',NULL,1)").run(
        id,
        external ? 'external' : 'local',
        at,
        external?.id ?? 'device'
      )
      if (!external) await mkdir(root.dir, { recursive: true, mode: 0o700 })
      const space = await statfs(root.dir)
      if (space.bavail * space.bsize < 32 * 1024 * 1024) throw Error('SPACE')
      const stage = { ...root, dir: join(root.dir, id + '.partial') }
      await mkdir(stage.dir, { mode: 0o700 })
      const copy = exportEncrypted(source, stage)
      onPinned?.()
      let added = 0,
        processed = 0
      for (const f of copy.files) {
        if (await absent(join(root.dir, 'objects', f.object_key))) {
          await publish(root, f.account_id, await verified(source, f), f.object_key)
          added++
        }
        await external?.progress?.(++processed / copy.files.length)
      }
      const info: Manifest = {
        id,
        at,
        format: 1,
        app: app.version,
        schema,
        database: await checksum(stage.dir),
        ...copy,
        added
      }
      await publish(stage, 'manifest', Buffer.from(JSON.stringify(info)), id)
      const sealed = JSON.parse((await readObject(stage, 'manifest', id)).toString()) as Manifest
      await validate(root, stage, sealed)
      await rename(stage.dir, placement(root, id).dir)
      const coverage = [
        '核心资料及 ' + info.files.length + ' 个文件',
        '本次新增 ' + added + '，省略可补取缓存 ' + info.omitted + '，未下载 ' + info.missing
      ]
      db.prepare(
        "UPDATE backup_points SET verified_at=?,state='verified',pinned=0,manifest_ref=? WHERE id=?"
      ).run(Date.now(), JSON.stringify(coverage), id)
      if (!external) await prune().catch(() => {})
      return info
    } catch (e) {
      db.prepare("UPDATE backup_points SET state='failed',pinned=0 WHERE id=? AND state='building'").run(
        id
      )
      throw e
    } finally {
      busy = false
    }
  }
  async function due(at = Date.now()) {
    const last = points()[0]
    if (
      busy ||
      !db.prepare('SELECT 1 FROM accounts LIMIT 1').get() ||
      (last &&
        new Date(last.at).toDateString() === new Date(at).toDateString() &&
        (last.verified || at - last.at < 3600000))
    )
      return
    return take(at)
  }
  return {
    list,
    take,
    due,
    verify: (id: string) => verifyPoint(root, id),
    get busy() {
      return busy
    }
  }
}
