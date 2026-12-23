import { activeObjects } from './objects.ts'
import { randomUUID } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import type Database from 'better-sqlite3'
import { digest, discard, publish, readObject } from './objects.ts'
import type { Vault } from './database.ts'
import type { Ref } from '../../shared/messages.ts'
import { limits } from '../../shared/attachments.ts'
import { mailFingerprint } from '../mail/identity.ts'
import type { Position, simulatedProvider } from '../mail/device.ts'
import { sampleOriginal, type SimAccount } from '../mail/sample-mail.ts'

type Provider = ReturnType<typeof simulatedProvider>
type Part = {
  id: string
  message_id: string
  part_id: string
  kind: string
  blob_id: string | null
  state: string
  size_bytes: number
}
type Blob = { id: string; object_key: string; digest: string; retention: string; size_bytes: number }
export type DownloadOptions = { vault?: Vault; available?: () => Promise<number>; cacheLimit?: number }
const reserve = 32 * 1024 * 1024
export function retentionStore(db: Database.Database, provider: Provider, options: DownloadOptions) {
  const vault = options.vault
  const cacheLimit = options.cacheLimit ?? 2 * 1024 ** 3
  const location =
    db.prepare(`SELECT m.fingerprint,COALESCE(f.purpose,f.name) AS folder,CAST(l.remote_id AS INTEGER) AS uid
 FROM current_locations l JOIN folders f ON l.account_id=f.account_id AND f.id=l.folder_id
 JOIN messages m ON l.account_id=m.account_id AND l.message_id=m.id WHERE l.account_id=? AND l.message_id=? AND l.generation='1'`)
  const getPart = db.prepare('SELECT * FROM attachments WHERE account_id=? AND id=?')
  const findBlob = db.prepare('SELECT * FROM blobs WHERE account_id=? AND digest=?')
  const held = db
    .prepare(
      `SELECT EXISTS(SELECT 1 FROM backup_points WHERE pinned=1) OR
 EXISTS(SELECT 1 FROM draft_attachments WHERE account_id=? AND blob_id=?) OR
 EXISTS(SELECT 1 FROM attachments a JOIN messages m ON a.account_id=m.account_id AND m.id=a.message_id
 WHERE a.account_id=? AND a.blob_id=? AND (m.keep_local=1 OR m.local_archived=1 OR a.state IN ('quarantine','save_only') OR json_extract(m.policy_json,'$.remoteGone')=1))`
    )
    .pluck()
  const stage = db.prepare('INSERT OR IGNORE INTO object_cleanup VALUES(?)')
  const unstage = db.prepare('DELETE FROM object_cleanup WHERE object_key=?')
  const active = activeObjects(db)
  async function cleanup() {
    if (!vault || db.prepare('SELECT 1 FROM backup_points WHERE pinned=1').get()) return
    for (const key of db.prepare('SELECT object_key FROM object_cleanup').pluck().all() as string[]) {
      if (active.has(key) || db.prepare('SELECT 1 FROM blobs WHERE object_key=?').get(key)) continue
      await discard(vault, key)
      unstage.run(key)
    }
  }
  function source(account: SimAccount, id: string) {
    if (account.disconnected) return
    const snapshot = provider.snapshot(account)
    for (const p of location.all(account.id, id) as (Position & { fingerprint: string })[]) {
      const record = snapshot.find(p)
      if (record && mailFingerprint(record.mail) === p.fingerprint) return record
    }
  }
  const hydrate = db.transaction((account: SimAccount, id: string) => {
    if (
      !db
        .prepare("SELECT 1 FROM messages WHERE account_id=? AND id=? AND content_state='headers'")
        .get(account.id, id)
    )
      return false
    const row = source(account, id)
    if (!row) return false
    const { text, html } = row.mail
    db.prepare(
      `UPDATE messages SET plain=?,html=?,clean_text=?,content_state='complete',revision=revision+1 WHERE account_id=? AND id=?`
    ).run(text, html ?? null, text, account.id, id)
    db.prepare(
      `INSERT INTO index_changes(account_id,object_key,revision,op) SELECT account_id,id,revision,'upsert' FROM messages WHERE account_id=? AND id=?`
    ).run(account.id, id)
    return true
  })
  function retire(accountId: string, blobId: string) {
    const removed = db
      .prepare(
        `DELETE FROM blobs WHERE account_id=? AND id=? AND NOT EXISTS
   (SELECT 1 FROM attachments WHERE account_id=? AND blob_id=?) AND NOT EXISTS
   (SELECT 1 FROM draft_attachments WHERE account_id=? AND blob_id=?) RETURNING object_key`
      )
      .pluck()
      .get(accountId, blobId, accountId, blobId, accountId, blobId)
    if (removed) stage.run(removed)
  }
  function dataFor(account: SimAccount, part: Part) {
    const row = source(account, part.message_id)
    if (!row) return
    return part.kind === 'original' ? sampleOriginal(row) : row.files[part.part_id]
  }
  const release = db.transaction((account: SimAccount, part: Part) => {
    if (
      !part.blob_id ||
      part.state !== 'available' ||
      account.storage === 'full' ||
      account.retention === 'personal'
    )
      return false
    const args = [account.id, part.blob_id]
    if (held.get(...args, ...args)) return false
    const blob = db
      .prepare("SELECT * FROM blobs WHERE account_id=? AND id=? AND retention='cache'")
      .get(...args) as Blob | undefined
    if (!blob) return false
    const data = dataFor(account, part)
    if (!data || digest(data) !== blob.digest) return false
    db.prepare(
      "UPDATE attachments SET blob_id=NULL,state='remote',extraction_json=NULL WHERE account_id=? AND id=? AND blob_id=?"
    ).run(account.id, part.id, part.blob_id)
    retire(account.id, part.blob_id)
    return true
  })
  async function trim(account: SimAccount, needed: number) {
    const current = db
      .prepare("SELECT coalesce(sum(size_bytes),0) FROM blobs WHERE account_id=? AND retention='cache'")
      .pluck()
    if (Number(current.get(account.id)) + needed <= cacheLimit) return
    if (needed > cacheLimit) throw Error('SPACE')
    const rows = db
      .prepare(
        `SELECT a.* FROM attachments a JOIN blobs b ON a.account_id=b.account_id AND b.id=a.blob_id
   WHERE a.account_id=? AND b.retention='cache' ORDER BY b.last_access_at`
      )
      .all(account.id) as Part[]
    for (const row of rows) {
      if (release(account, row) && Number(current.get(account.id)) + needed <= cacheLimit) break
    }
    await cleanup()
    if (Number(current.get(account.id)) + needed > cacheLimit) throw Error('SPACE')
  }
  async function store(account: SimAccount, part: Part, keep: boolean, signal?: AbortSignal) {
    if (!vault) throw Error('LOCKED')
    const data = dataFor(account, part)
    if (!data || data.length > limits.file || part.size_bytes !== data.length) throw Error('UNAVAILABLE')
    const hash = digest(data)
    const previous = findBlob.get(account.id, hash) as Blob | undefined
    const retention =
      keep || account.storage === 'full' || account.retention === 'personal' ? 'keep' : 'cache'
    if (previous) {
      const bytes = await readObject(vault, account.id, previous.object_key)
      if (digest(bytes) !== hash) throw Error('STORAGE')
    } else {
      if (retention === 'cache') await trim(account, data.length)
      const available = options.available
        ? await options.available()
        : await statfs(vault.dir).then((s) => s.bavail * s.bsize)
      if (available < reserve + data.length + 28) throw Error('SPACE')
    }
    const key = randomUUID()
    active.add(key)
    try {
      if (!previous) {
        stage.run(key)
        await publish(vault, account.id, data, key)
      }
      db.transaction(() => {
        if (signal?.aborted) throw Error('CANCELLED')
        const current = getPart.get(account.id, part.id) as Part | undefined
        if (!current || current.message_id !== part.message_id || current.blob_id !== part.blob_id)
          throw Error('CONFLICT')
        const verified = dataFor(account, current)
        if (!verified || digest(verified) !== hash) throw Error('CONFLICT')
        const duplicate = findBlob.get(account.id, hash) as Blob | undefined
        if (previous && previous.id !== duplicate?.id) throw Error('CONFLICT')
        const blobId = duplicate?.id ?? randomUUID()
        if (!duplicate) {
          db.prepare('INSERT INTO blobs VALUES(?,?,?,?,?,?,?,?)').run(
            account.id,
            blobId,
            key,
            hash,
            data.length,
            retention,
            Date.now(),
            Date.now()
          )
          unstage.run(key)
        } else
          db.prepare(
            "UPDATE blobs SET last_access_at=?,verified_at=?,retention=CASE WHEN retention='cache' THEN ? ELSE retention END WHERE account_id=? AND id=?"
          ).run(Date.now(), Date.now(), retention, account.id, blobId)
        db.prepare(
          `UPDATE attachments SET blob_id=?,state=CASE WHEN state='remote' THEN 'available' ELSE state END WHERE account_id=? AND id=?`
        ).run(blobId, account.id, part.id)
      })()
    } finally {
      active.delete(key)
    }
  }
  async function file(account: SimAccount, ref: Ref, action: 'download' | 'keep' | 'releaseCache') {
    if (account.id !== ref.accountId) throw Error('POLICY')
    const part = getPart.get(account.id, ref.id) as Part | undefined
    if (!part || part.kind !== 'attachment') throw Error('POLICY')
    if (action === 'releaseCache') {
      if (!release(account, part)) throw Error('POLICY')
      await cleanup()
    } else if (action === 'keep' && part.blob_id) {
      const local = db
        .prepare('SELECT * FROM blobs WHERE account_id=? AND id=?')
        .get(account.id, part.blob_id) as Blob | undefined
      if (
        !local ||
        !vault ||
        digest(await readObject(vault, account.id, local.object_key)) !== local.digest
      )
        throw Error('STORAGE')
      const saved = db
        .prepare(
          "UPDATE blobs SET retention='keep' WHERE account_id=? AND id=? AND verified_at IS NOT NULL AND retention='cache'"
        )
        .run(account.id, part.blob_id)
      if (!saved.changes) throw Error('POLICY')
    } else await store(account, part, action === 'keep')
  }
  function confirmedRemoval(account: SimAccount, p: Position) {
    // Only an explicit provider tombstone, never a missing page, reaches here.
    const id = db
      .prepare(
        `UPDATE message_locations SET active=0 WHERE account_id=? AND folder_id IN
    (SELECT id FROM folders WHERE account_id=? AND COALESCE(purpose,name)=?) AND generation='1' AND remote_id=? AND active=1 RETURNING message_id`
      )
      .pluck()
      .get(account.id, account.id, p.folder, String(p.uid))
    if (
      !id ||
      db
        .prepare('SELECT 1 FROM message_locations WHERE account_id=? AND message_id=? AND active=1')
        .get(account.id, id)
    )
      return
    const args = [account.id, id]
    const parts = db
      .prepare('SELECT * FROM attachments WHERE account_id=? AND message_id=? AND blob_id IS NOT NULL')
      .all(...args) as Part[]
    const protect =
      account.retention === 'personal' ||
      account.storage === 'full' ||
      db
        .prepare(
          `SELECT 1 FROM messages WHERE account_id=? AND id=? AND (local_archived=1 OR keep_local=1)
   UNION ALL SELECT 1 FROM drafts WHERE account_id=? AND ref_message_id=?
   UNION ALL SELECT 1 FROM backup_points WHERE pinned=1
   UNION ALL SELECT 1 FROM pending_operations WHERE account_id=? AND json_extract(target_json,'$.id')=? AND state NOT IN ('done','superseded')`
        )
        .get(...args, ...args, ...args) ||
      parts.some(
        (part) =>
          held.get(account.id, part.blob_id, account.id, part.blob_id) ||
          !db
            .prepare("SELECT 1 FROM blobs WHERE account_id=? AND id=? AND retention='cache'")
            .get(account.id, part.blob_id)
      )
    if (protect) {
      db.prepare(
        `UPDATE messages SET local_archived=1,policy_json=json_set(policy_json,'$.remoteGone',1),revision=revision+1 WHERE account_id=? AND id=?`
      ).run(...args)
      return
    }
    db.prepare('DELETE FROM attachments WHERE account_id=? AND message_id=?').run(...args)
    for (const part of parts) retire(account.id, part.blob_id!)
    db.prepare(
      `UPDATE messages SET plain=NULL,html=NULL,clean_text=NULL,content_state='removed',revision=revision+1 WHERE account_id=? AND id=?`
    ).run(...args)
    db.prepare(
      `INSERT INTO index_changes(account_id,object_key,revision,op) SELECT account_id,id,revision,'delete' FROM messages WHERE account_id=? AND id=?`
    ).run(...args)
  }
  const remove = db.transaction((account: SimAccount, positions: Position[]) => {
    for (const p of positions) confirmedRemoval(account, p)
  })
  async function background(account: SimAccount, signal: AbortSignal) {
    await cleanup()
    if (account.storage === 'economy' || !vault) return
    const ids = db
      .prepare(
        `SELECT id FROM messages m WHERE m.account_id=? AND (?
   OR m.local_archived=1 OR EXISTS(SELECT 1 FROM current_locations l WHERE l.message_id=m.id AND l.account_id=m.account_id AND json_extract(l.flags_json,'$.starred')=1))
   AND EXISTS(SELECT 1 FROM current_locations l WHERE l.message_id=m.id AND l.account_id=m.account_id)
   AND NOT EXISTS(SELECT 1 FROM attachments a WHERE a.account_id=m.account_id AND a.message_id=m.id AND a.kind='original') ORDER BY received_at DESC`
      )
      .pluck()
      .all(account.id, Number(account.storage === 'full')) as string[]
    for (const id of ids) {
      const row = source(account, id)
      if (!row) continue
      db.prepare(
        `INSERT INTO attachments(account_id,id,message_id,part_id,kind,mime,size_bytes,state) VALUES(?,?,?,'source','original','message/rfc822',?,'remote')`
      ).run(account.id, randomUUID(), id, sampleOriginal(row).length)
    }
    const pending = db
      .prepare(
        `SELECT a.* FROM attachments a JOIN messages m ON m.account_id=a.account_id AND a.message_id=m.id
    WHERE a.account_id=? AND a.state='remote' AND (a.kind='original' OR ?) AND EXISTS
    (SELECT 1 FROM current_locations l WHERE l.message_id=m.id AND l.account_id=m.account_id)
    ORDER BY m.received_at DESC`
      )
      .all(account.id, Number(account.storage === 'full')) as Part[]
    for (const p of pending) {
      if (signal.aborted) return
      await store(account, p, true, signal)
    }
  }
  function summary(id: string) {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total,COUNT(blob_id) AS present FROM attachments WHERE account_id=? AND kind='attachment'`
      )
      .get(id) as { total: number; present: number }
    const missing = db
      .prepare("SELECT COUNT(*) FROM messages WHERE account_id=? AND content_state='headers'")
      .pluck()
      .get(id)
    const bytes = Number(
      db.prepare('SELECT coalesce(sum(size_bytes),0) FROM blobs WHERE account_id=?').pluck().get(id)
    )
    return {
      missing: Number(missing),
      coverage:
        '附件已下载 ' +
        row.present +
        ' / ' +
        row.total +
        ' · 本地文件 ' +
        (bytes / 1024).toFixed(1) +
        ' KB'
    }
  }
  return { hydrate, background, remove, file, cleanup, summary }
}
