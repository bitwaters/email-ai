import { randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile, readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { derive, openDatabase, type Vault } from './database.ts'
import { digest, publish, readObject } from './objects.ts'

type ObjectRef = { account_id: string; object_key: string; digest: string; size_bytes: number }

function references(db: Database.Database) {
  if (
    db.pragma('integrity_check', { simple: true }) !== 'ok' ||
    (db.pragma('foreign_key_check') as unknown[]).length ||
    db.prepare('SELECT 1 FROM attachments WHERE blob_id IS NULL').get()
  )
    throw Error('INCOMPLETE')
  return db.prepare('SELECT account_id,object_key,digest,size_bytes FROM blobs').all() as ObjectRef[]
}

async function validate(vault: Vault) {
  const db = openDatabase({ ...vault, readonly: true }, 'core', '')
  try {
    for (const ref of references(db)) {
      const data = await readObject(vault, ref.account_id, ref.object_key)
      if (digest(data) !== ref.digest || data.length !== ref.size_bytes) throw Error('INCOMPLETE')
    }
  } finally {
    db.close()
  }
}

// Phase 0 synthetic store only. No credential table or live queue is eligible for export.
async function exportCore(source: Vault, target: Vault, onPinned?: () => void) {
  // ATTACH inherits the opening flags. Create only the new encrypted destination,
  // then reopen with fileMustExist before attaching the established source.
  openDatabase({ ...target, fresh: true }, 'core', '').close()
  const db = openDatabase(target, 'core', '')
  const sourceKey = derive(source.key, 'core')
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL')
    db.prepare('ATTACH DATABASE ? AS origin KEY ?').run(
      join(source.dir, 'core.db'),
      "x'" + sourceKey.toString('hex') + "'"
    )
    if (
      Number(db.pragma('origin.cipher_status', { simple: true })) !== 1 ||
      db.pragma('origin.user_version', { simple: true }) !== 1
    )
      throw Error('UNSUPPORTED')
    db.exec('BEGIN')
    try {
      if (
        db
          .prepare("SELECT 1 FROM origin.accounts WHERE provider!='local' OR secret_ref IS NOT NULL")
          .get()
      )
        throw Error('UNSUPPORTED')
      const refs = db
        .prepare('SELECT account_id,object_key,digest,size_bytes FROM origin.blobs')
        .all() as ObjectRef[]
      onPinned?.()
      db.exec("SELECT sqlcipher_export('main','origin')")
      for (const ref of refs) {
        const data = await readObject(source, ref.account_id, ref.object_key)
        if (digest(data) !== ref.digest) throw Error('INCOMPLETE')
        await publish(target, ref.account_id, data, ref.object_key)
      }
      db.exec('COMMIT')
    } catch (error) {
      if (db.inTransaction) db.exec('ROLLBACK')
      throw error
    }
    db.exec('DETACH DATABASE origin')
  } finally {
    sourceKey.fill(0)
    db.close()
  }
  await validate(target)
}

export async function snapshot(
  source: Vault,
  destination: string,
  recovery: Uint8Array,
  onPinned?: () => void
) {
  const id = randomUUID()
  const staging = join(destination, id + '.part')
  const complete = join(destination, id + '.relay')
  await mkdir(staging, { mode: 0o700 })
  await exportCore(source, { dir: staging, key: recovery, fresh: false }, onPinned)
  await writeFile(join(staging, 'format'), 'relay-phase-0-v1', { mode: 0o600, flag: 'wx', flush: true })
  await rename(staging, complete)
  return complete
}

// Offline only. Pick a package without opening the old profile or contacting a provider.
// The caller controls the empty destination and supplies a new device key.
export async function recover(
  selected: string,
  recovery: Uint8Array,
  destination: string,
  deviceKey: Uint8Array
) {
  if (
    !selected.endsWith('.relay') ||
    !(await lstat(selected)).isDirectory() ||
    (await readFile(join(selected, 'format'), 'utf8')) !== 'relay-phase-0-v1'
  )
    throw Error('UNSUPPORTED')
  const source = { dir: selected, key: recovery, readonly: true, fresh: false }
  await validate(source)
  const staging = join(destination, randomUUID() + '.part')
  await mkdir(staging, { mode: 0o700 })
  await exportCore(source, { dir: staging, key: deviceKey, fresh: false })
  // A unique directory is returned for review, never overwrite an existing profile.
  const restored = join(destination, randomUUID())
  await rename(staging, restored)
  return restored
}
