import { createRequire } from 'node:module'
import Database from 'better-sqlite3'
import { hkdfSync } from 'node:crypto'
import { join } from 'node:path'
import { lstatSync } from 'node:fs'

export type Vault = { dir: string; key: Uint8Array; fresh: boolean; marker?: string; readonly?: boolean }
export function derive(key: Uint8Array, usage: string) {
  if (key.byteLength !== 32) throw Error('LOCKED')
  return Buffer.from(hkdfSync('sha256', key, '', 'relay/v1/' + usage, 32))
}

export function openDatabase(
  vault: Vault,
  name: 'core' | 'search' | 'vector',
  schema: string,
  configure?: (db: Database.Database) => void,
  migrations: string[] = [],
  inspectOnly = false
) {
  const file = join(vault.dir, name + '.db')
  const existing = lstatSync(file, { throwIfNoEntry: false })
  if (vault.fresh ? existing : !existing?.isFile() || !existing.size) throw Error('STORAGE')
  const key = derive(vault.key, name)
  const load = typeof require === 'function' ? require : createRequire(import.meta.url)
  const db = new Database(file, {
    readonly: !!vault.readonly,
    fileMustExist: !vault.fresh,
    nativeBinding: join(
      load.resolve('better-sqlite3/package.json'),
      '../build/Release/better_sqlite3.node'
    )
  })
  try {
    if (!db.pragma('cipher_version', { simple: true })) throw Error('UNSUPPORTED')
    db.pragma('cipher_memory_security = ON')
    db.pragma('key = "x\'' + key.toString('hex') + '\'"')
    if (Number(db.pragma('cipher_status', { simple: true })) !== 1) throw Error('LOCKED')
    const version = Number(db.pragma('user_version', { simple: true }))
    if (
      vault.fresh
        ? version !== 0
        : !Number.isSafeInteger(version) || version < 1 || version > migrations.length + 1
    )
      throw Error('STORAGE')
    if (vault.readonly && !inspectOnly && version !== migrations.length + 1) throw Error('STORAGE')
    db.pragma('temp_store = MEMORY')
    // Allow the active indexes of a history page to stay in the encrypted connection's memory cache.
    if (name === 'core') db.pragma('cache_size = -32768')
    db.pragma('foreign_keys = ON')
    if (
      db.pragma('foreign_keys', { simple: true }) !== 1 ||
      db.prepare(`SELECT json_extract('{"v":1}', '$.v')`).pluck().get() !== 1
    )
      throw Error('UNSUPPORTED')
    configure?.(db)
    if (!vault.readonly) db.pragma('journal_mode = WAL')
    if (!vault.readonly && version < migrations.length + 1)
      db.transaction(() => {
        const steps = [schema, ...migrations]
        for (let n = version; n < steps.length; n++) {
          db.exec(steps[n]!)
          db.pragma('user_version = ' + (n + 1))
        }
        if (
          name === 'core' &&
          version > 0 &&
          (db.pragma('integrity_check', { simple: true }) !== 'ok' ||
            (db.pragma('foreign_key_check') as unknown[]).length)
        )
          throw Error('STORAGE')
      }).immediate()
    return db
  } catch (error) {
    db.close()
    throw error
  } finally {
    key.fill(0)
  }
}
