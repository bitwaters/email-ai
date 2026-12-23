import { scanWal } from './scan'
import { publish, digest, readObject } from './objects'
import { verifyVector } from './vector'
import { verifySearch } from './search'
import { randomUUID } from 'node:crypto'
import { openDatabase, type Vault } from './database'
import schema from './core-v1.sql?raw'
import type { Detail } from '../../shared/messages'
import type { ProbeStage } from '../../shared/storage-probe'

export async function verifyStore(vault: Vault, input: Detail, stage: (step: ProbeStage) => void) {
  const db = openDatabase(vault, 'core', schema)
  const { accountId, id, subject, time, from, to } = input
  try {
    stage('core')
    if (vault.fresh)
      db.transaction(() => {
        db.prepare(
          "INSERT INTO accounts(id,address,provider,protocol,connection_json,created_at) VALUES(?,?,'local','imap_smtp','{}',?)"
        ).run(accountId, to[0]!.address, time)
        db.prepare(
          `INSERT INTO messages(account_id,id,headers_json,subject,sender,recipients_json,received_at,plain,content_state)
                  VALUES(?,?,'{}',?,?,?,?,?,'complete')`
        ).run(
          accountId,
          id,
          subject,
          from.address,
          JSON.stringify(to),
          time,
          input.blocks[0]!.text + ' ' + (vault.marker || randomUUID().replaceAll('-', ''))
        )
        db.prepare(
          "INSERT INTO index_changes(account_id,object_key,revision,op) VALUES(?,?,1,'upsert')"
        ).run(accountId, id)
      })()
    const row = db
      .prepare('SELECT id,subject,plain FROM messages WHERE account_id=? AND id=?')
      .get(accountId, id) as { id: string; subject: string; plain: string } | undefined
    if (
      !row ||
      (db.pragma('foreign_key_check') as unknown[]).length ||
      db.pragma('quick_check', { simple: true }) !== 'ok'
    )
      throw Error('STORAGE')
    if (vault.marker && !row.plain.endsWith(vault.marker)) throw Error('DISK_CHECK')
    const attachment = Buffer.from('签收单 ' + row.plain)
    if (vault.fresh) {
      stage('publish')
      const object = await publish(vault, accountId, attachment)
      db.transaction(() => {
        db.prepare(
          `INSERT INTO blobs(account_id,id,object_key,digest,size_bytes,retention,verified_at)
                    VALUES(?,'receipt',?,?,?,'permanent',?)`
        ).run(accountId, object, digest(attachment), attachment.length, time)
        db.prepare(
          `INSERT INTO attachments(account_id,id,message_id,part_id,kind,filename,blob_id,state)
                    VALUES(?,'a1',?,'1','attachment','签收单.txt','receipt','local')`
        ).run(accountId, id)
      })()
    }
    stage('object')
    const file = db
      .prepare(
        `SELECT object_key,digest FROM blobs b JOIN attachments a
      ON a.account_id=b.account_id AND a.blob_id=b.id WHERE a.account_id=? AND a.message_id=?`
      )
      .get(accountId, id) as { object_key: string; digest: string }
    const actual = await readObject(vault, accountId, file.object_key)
    if (digest(actual) !== file.digest || !actual.equals(attachment)) throw Error('STORAGE')
    if (vault.fresh && vault.marker) scanWal(vault.dir, 'core', vault.marker)
    stage('vector')
    let vector
    try {
      vector = verifyVector(vault, db, accountId, row.id)
    } catch {
      vector = null
    }
    stage('search')
    return {
      created: vault.fresh,
      sqlite: db.prepare('SELECT sqlite_version()').pluck().get(),
      sqlcipher: db.pragma('cipher_version', { simple: true }),
      id: row.id,
      digest: digest(Buffer.from(row.plain)),
      vector,
      ...verifySearch(vault, db, accountId, row)
    }
  } finally {
    db.close()
  }
}
