import { scanWal } from './scan'
import type Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getLoadablePath } from 'sqlite-vec'
import { openDatabase, type Vault } from './database'
import schema from './vector-v1.sql?raw'

declare const __VEC_DIGEST__: string

export function loadVector(db: Database.Database) {
  const path = getLoadablePath().replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')
  if (
    !__VEC_DIGEST__ ||
    createHash('sha256').update(readFileSync(path)).digest('hex') !== __VEC_DIGEST__
  )
    throw Error('UNSUPPORTED')
  db.loadExtension(path)
}

export function verifyVector(vault: Vault, core: Database.Database, account: string, id: string) {
  const db = openDatabase(vault, 'vector', schema, loadVector)
  try {
    const version = db.prepare('SELECT vec_version()').pluck().get()
    if (version !== 'v0.1.9') throw Error('UNSUPPORTED')
    const values = new Float32Array(1024)
    values[0] = 1
    const vector = Buffer.from(values.buffer)
    if (vault.fresh) {
      db.transaction(() => {
        db.prepare("INSERT INTO space VALUES(1,'synthetic','1',1024,'unit')").run()
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO chunks
          (account_id,source_key,revision,part_key,policy_ref,content_key)
          VALUES(?,?,1,'body','local',?)`
          )
          .run(account, id, vault.marker || 'sample')
        db.prepare('INSERT INTO embeddings(rowid,embedding) VALUES(?,?)').run(
          BigInt(lastInsertRowid),
          vector
        )
      })()
      if (vault.fresh && vault.marker) scanWal(vault.dir, 'vector', vault.marker)
      core
        .prepare('UPDATE index_changes SET vector_done=1 WHERE account_id=? AND object_key=?')
        .run(account, id)
    }
    const hit = db
      .prepare(
        `SELECT source_key,distance FROM chunks JOIN embeddings ON chunks.rowid=embeddings.rowid
      WHERE embedding MATCH ? AND k=1 AND account_id=? AND policy_ref='local'`
      )
      .get(vector, account) as { source_key: string; distance: number } | undefined
    if (hit?.source_key !== id || hit.distance !== 0) throw Error('VECTOR')
    return { version, id: hit.source_key, distance: hit.distance }
  } finally {
    db.close()
  }
}
