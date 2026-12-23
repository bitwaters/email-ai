import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase, type Vault } from './database.ts'
import { exportEncrypted, verified } from './daily.ts'
import { publish } from './objects.ts'
import { recoverBilling } from '../ai/budget.ts'
import { recoverQueue } from '../writing/resume.ts'
import type Database from 'better-sqlite3'

function freeze(db: Database.Database, version: number) {
  db.transaction(() => {
    db.exec('UPDATE accounts SET disconnected=1,cloud_ai=0')
    if (version >= 14) recoverQueue(db, true)
    if (version >= 15) recoverBilling(db, true)
  })()
}
function check(db: Database.Database) {
  if (
    db.pragma('integrity_check', { simple: true }) !== 'ok' ||
    (db.pragma('foreign_key_check') as unknown[]).length
  )
    throw Error('STORAGE')
}

// One exclusive desktop profile. Never copy the live SQLite file or replace a
// working directory. Only the unpublished, closed export is copied for rehearsal.
export async function upgrade(
  v: Vault,
  schema: string,
  steps: string[],
  checkpoint?: (n: number) => void
) {
  const start = (where: Vault, n = steps.length) =>
    openDatabase(where, 'core', schema, undefined, steps.slice(0, n))
  if (v.fresh) return start(v)
  const marker = join(v.dir, 'upgrade.pending')
  const probe = openDatabase({ ...v, readonly: true }, 'core', schema, undefined, steps, true)
  const from = Number(probe.pragma('user_version', { simple: true }))
  probe.close()
  if (existsSync(marker)) {
    const old = start(v, from - 1)
    try {
      freeze(old, from)
    } finally {
      old.close()
    }
    await unlink(marker)
  }
  if (from === steps.length + 1) return start(v)
  const dir = join(v.dir, 'upgrade-' + randomUUID())
  const point = { ...v, dir }
  await mkdir(dir, { mode: 0o700 })
  const copy = exportEncrypted(v, point, from, false)
  for (const ref of copy.files) {
    await publish(point, ref.account_id, await verified(v, ref), ref.object_key)
    await verified(point, ref)
  }
  const original = start({ ...point, readonly: true }, from - 1)
  try {
    check(original)
  } finally {
    original.close()
  }
  const trial = { ...v, dir: join(dir, 'trial') }
  await mkdir(trial.dir, { mode: 0o700 })
  await copyFile(join(dir, 'core.db'), join(trial.dir, 'core.db'))
  await writeFile(marker, JSON.stringify({ from, to: steps.length + 1 }), {
    flag: 'wx',
    mode: 0o600,
    flush: true
  })
  try {
    for (let n = from; n <= steps.length; n++) {
      const tmp = start(trial, n)
      try {
        check(tmp)
      } finally {
        tmp.close()
      }
      await writeFile(join(dir, 'v' + (n + 1) + '.ok'), 'verified', {
        flag: 'wx',
        mode: 0o600,
        flush: true
      })
      checkpoint?.(n + 1)
    }
    // All steps on the original commit as one transaction, or none do.
    const db = start(v)
    try {
      check(db)
      await rename(marker, join(dir, 'applied'))
      return db
    } catch (e) {
      db.close()
      throw e
    }
  } catch (e) {
    const old = start(v, from - 1)
    try {
      freeze(old, from)
    } finally {
      old.close()
    }
    throw e
  }
}
