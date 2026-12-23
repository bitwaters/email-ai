import { randomUUID, randomBytes } from 'node:crypto'
import {
  mkdir,
  writeFile,
  readFile,
  rename,
  lstat,
  readdir,
  unlink,
  rm,
  statfs,
  realpath
} from 'node:fs/promises'
import { join, sep } from 'node:path'
import type Database from 'better-sqlite3'
import type { Vault } from './database.ts'
import { daily, manifest, verifyPoint } from './daily.ts'
import { discard, publish, readObject } from './objects.ts'
import { z } from 'zod'
type DB = Database.Database
export type Medium = Vault & { id: string; hours: number }
export async function createMedium(parent: string, keyFile: string, hours = 24): Promise<Medium> {
  const base = await realpath(parent)
  const id = randomUUID()
  const dir = join(base, 'Relay-' + id)
  const key = randomBytes(32)
  await mkdir(dir, { mode: 0o700 })
  const m = { id, dir, key, hours, fresh: false }
  await publish(m, 'identity', Buffer.from(id), id)
  await writeFile(keyFile, key, { mode: 0o600, flag: 'wx', flush: true })
  const check = await openMedium(dir, keyFile)
  check.key.fill(0)
  return m
}
export async function openMedium(path: string, keyFile: string) {
  const dir = await realpath(path)
  const id = z.uuid().parse(
    dir
      .split(sep)
      .at(-1)
      ?.replace(/^Relay-/, '')
  )
  if ((await lstat(keyFile)).size !== 32) throw Error('LOCKED')
  const key = await readFile(keyFile)
  const v = { dir, id, key, fresh: false, hours: 24 }
  await identify(v)
  return v
}
async function identify(m: Medium) {
  if (!(await lstat(m.dir)).isDirectory() || (await readObject(m, 'identity', m.id)).toString() !== m.id)
    throw Error('LOCKED')
}
const interrupted = new Map<string, string>()
async function locked<T>(m: Medium, run: () => Promise<T>) {
  await identify(m)
  const token = randomUUID()
  const path = join(m.dir, '.writer')
  const own = interrupted.get(path)
  if (own && (await readFile(path, 'utf8').catch(() => null)) === own) await unlink(path)
  interrupted.delete(path)
  await writeFile(path, token, { flag: 'wx', mode: 0o600, flush: true })
  try {
    const probe = join(m.dir, '.test-' + token)
    await writeFile(probe, token, { flag: 'wx', flush: true })
    await rename(probe, probe + '.ready')
    if ((await readFile(probe + '.ready', 'utf8')) !== token) throw Error('STORAGE')
    await unlink(probe + '.ready')
    return await run()
  } finally {
    if ((await readFile(path, 'utf8').catch(() => null)) === token) await unlink(path)
    else interrupted.set(path, token)
  }
}
type Point = { id: string; at: number; protected: boolean }
export function retained(points: Point[]) {
  const sets = [new Set<string>(), new Set<string>(), new Set<string>()]
  const keep = new Set<string>()
  for (const p of [...points].sort((a, b) => b.at - a.at)) {
    const date = new Date(p.at)
    const iso = date.toISOString()
    const monday = new Date(p.at - ((date.getUTCDay() + 6) % 7) * 86400000)
    const keys = [iso.slice(0, 10), monday.toISOString().slice(0, 10), iso.slice(0, 7)]
    if (p.protected) keep.add(p.id)
    keys.forEach((key, i) => {
      const seen = sets[i]!
      if (seen.size < [7, 4, 12][i]! && !seen.has(key)) {
        seen.add(key)
        keep.add(p.id)
      }
    })
  }
  return keep
}
async function marked(dir: string) {
  try {
    return (await lstat(join(dir, '.keep'))).isFile()
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return false
  }
}
export async function catalog(m: Medium) {
  await identify(m)
  const points = []
  for (const file of await readdir(m.dir, { withFileTypes: true })) {
    if (!z.uuid().safeParse(file.name).success) continue
    if (!file.isDirectory()) throw Error('STORAGE')
    const info = await manifest(m, file.name)
    points.push({ ...info, protected: await marked(join(m.dir, file.name)) })
  }
  return points.sort((a, b) => b.at - a.at)
}
export function pin(m: Medium, id: string, value: boolean) {
  return locked(m, async () => {
    await verifyPoint(m, id)
    const mark = join(m.dir, id, '.keep')
    if (value) await writeFile(mark, 'keep', { flag: 'wx', mode: 0o600, flush: true })
    else await unlink(mark)
  })
}
async function prune(db: DB, m: Medium) {
  const points = await catalog(m)
  const keep = retained(points)
  const needed = new Set<string>(db.prepare('SELECT object_key FROM blobs').pluck().all() as string[])
  // Check every surviving manifest before retiring a single object.
  for (const p of points)
    if (keep.has(p.id)) {
      const info = await verifyPoint(m, p.id)
      for (const f of info.files) needed.add(f.object_key)
    }
  for (const p of points)
    if (!keep.has(p.id)) {
      const dir = join(m.dir, p.id)
      if (await marked(dir)) throw Error('CONFLICT')
      await rename(dir, dir + '.expired')
      db.prepare("DELETE FROM backup_points WHERE kind='external' AND id=?").run(p.id)
      await rm(dir + '.expired', { recursive: true })
      for (const f of p.files) if (!needed.has(f.object_key)) await discard(m, f.object_key)
    }
}
export function saveExternal(
  db: DB,
  v: Vault,
  m: Medium,
  at = Date.now(),
  progress?: (fraction: number) => Promise<void>
) {
  return locked(m, async () => {
    const last = (await catalog(m))[0]
    if (last) await verifyPoint(m, last.id)
    const space = await statfs(m.dir)
    const required =
      Number(db.pragma('page_count', { simple: true })) *
      Number(db.pragma('page_size', { simple: true }))
    if (space.bavail * space.bsize < required + 32 * 1024 * 1024) throw Error('SPACE')
    const result = await daily(db, v, m, { id: m.id, progress }).take(at)
    await prune(db, m)
    return result
  })
}
export async function rememberMedium(db: DB, v: Vault, m: Medium) {
  const key = await publish(
    v,
    'external-target',
    Buffer.from(JSON.stringify({ ...m, key: Buffer.from(m.key).toString('hex') }))
  )
  db.prepare("INSERT OR REPLACE INTO settings VALUES('external-target',?,1)").run(JSON.stringify(key))
}
export async function configured(db: DB, v: Vault): Promise<Medium | undefined> {
  const row = db.prepare("SELECT value_json FROM settings WHERE key='external-target'").pluck().get() as
    string | undefined
  if (!row) return
  const m = JSON.parse((await readObject(v, 'external-target', JSON.parse(row))).toString())
  return { ...m, key: Buffer.from(m.key, 'hex') }
}
export async function catchUp(db: DB, v: Vault, at = Date.now()) {
  const m = await configured(db, v)
  if (!m) return
  try {
    const last = Number(
      db
        .prepare("SELECT max(snapshot_at) FROM backup_points WHERE target_ref=? AND state='verified'")
        .pluck()
        .get(m.id)
    )
    if (!last || last + m.hours * 3600000 <= at) return await saveExternal(db, v, m, at)
  } finally {
    m.key.fill(0)
  }
}
