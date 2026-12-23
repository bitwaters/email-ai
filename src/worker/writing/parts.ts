import type Database from 'better-sqlite3'
import type { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { inspect } from '../reading/inspect.ts'
import { activeObjects, digest, publish, readObject, discard } from '../storage/objects.ts'
import type { Vault } from '../storage/database.ts'
import type { Ref } from '../../shared/messages.ts'
import type { DraftView, upload, version, Part } from '../../shared/writing.ts'
import { content, images } from '../../shared/writing.ts'
import { loadDraft, saveDraft, head } from './drafts.ts'

type DB = Database.Database
type Version = z.infer<typeof version>
export type BoundPart = Part & { blobId: string }
export function parts(db: DB, v: Version): BoundPart[] {
  const rows = db
    .prepare(
      'SELECT part_id,blob_id,meta_json FROM draft_attachments WHERE account_id=? AND draft_id=? AND revision=? ORDER BY rowid'
    )
    .all(v.accountId, v.id, v.revision) as { part_id: string; blob_id: string; meta_json: string }[]
  return rows.map((r) => ({ ...JSON.parse(r.meta_json), id: r.part_id, blobId: r.blob_id }))
}
export function forwarding(db: DB, source: Ref): BoundPart[] {
  return db
    .prepare(
      `SELECT a.id,a.filename AS name,a.mime,b.size_bytes AS bytes,b.id AS blobId
 FROM attachments a JOIN blobs b ON b.account_id=a.account_id AND b.id=a.blob_id JOIN messages m ON m.account_id=a.account_id AND m.id=a.message_id
 WHERE a.account_id=? AND a.message_id=? AND a.kind='attachment' AND a.state='available' AND b.verified_at IS NOT NULL AND coalesce(json_extract(m.policy_json,'$.review'),'')<>'quarantine' ORDER BY a.part_id`
    )
    .all(source.accountId, source.id)
    .map((r) => ({ ...(r as BoundPart), inline: false }))
}
export const describe = ({ blobId, ...meta }: BoundPart) => meta
export function bindParts(db: DB, d: DraftView | z.infer<typeof content>, extra?: BoundPart) {
  const { accountId, id, revision } = d
  const available = revision
    ? parts(db, d)
    : d.mode === 'forward' && d.source
      ? forwarding(db, d.source)
      : []
  if (extra) available.push(extra)
  const pics = images(d.editor.doc)
  const insert = db.prepare('INSERT INTO draft_attachments VALUES(?,?,?,?,?,?)')
  const unique = new Set<string>()
  for (const ref of d.attachments) {
    const part = available.find((p) => p.id === ref.id)
    if (ref.accountId !== accountId || !part || unique.has(ref.id) || part.inline !== pics.has(ref.id))
      throw Error('POLICY')
    unique.add(ref.id)
    insert.run(accountId, id, revision + 1, ref.id, part.blobId, JSON.stringify(describe(part)))
  }
  if ([...pics].some((key) => !unique.has(key)) || (extra && !unique.has(extra.id)))
    throw Error('POLICY')
}
export async function readPart(db: DB, vault: Vault, accountId: string, part: BoundPart) {
  const row = db
    .prepare(
      'SELECT object_key,digest,size_bytes FROM blobs WHERE account_id=? AND id=? AND verified_at IS NOT NULL'
    )
    .get(accountId, part.blobId) as
    { object_key: string; digest: string; size_bytes: number } | undefined
  if (!row || row.size_bytes !== part.bytes) throw Error('STORAGE')
  const data = await readObject(vault, accountId, row.object_key)
  if (data.length !== row.size_bytes || digest(data) !== row.digest) throw Error('STORAGE')
  return data
}
export async function attach(db: DB, vault: Vault, input: z.infer<typeof upload>) {
  const { draft: v, ticket, inline, name, mime, replaceId, doc } = input
  const { accountId, id } = v
  const base = loadDraft(db, v)
  if (!base || head(db, v) !== v.revision) throw Error('CONFLICT')
  const bytes = Buffer.from(input.bytes)
  const finding = await inspect(name, mime, bytes)
  if (
    !['save', 'text', 'unknown'].includes(finding) ||
    (inline &&
      (!/^image\/(jpeg|png)$/.test(mime) || finding !== 'save' || bytes.length > 8 * 1024 * 1024))
  )
    throw Error('UNSUPPORTED')
  if (replaceId && !base.parts.some((p) => p.id === replaceId && p.inline === inline))
    throw Error('POLICY')
  const hash = digest(bytes)
  const match = db.prepare('SELECT id FROM blobs WHERE account_id=? AND digest=?').pluck()
  const prior = match.get(accountId, hash) as string | undefined
  const key = randomUUID()
  const added = { id: ticket, inline, name, mime, bytes: bytes.length, blobId: prior ?? randomUUID() }
  const draft = content.parse({
    ...strip(base),
    editor: { ...base.editor, doc: doc ?? base.editor.doc },
    attachments: [...base.attachments.filter((r) => r.id !== replaceId), { accountId, id: ticket }]
  })
  if (prior) await readPart(db, vault, accountId, added)
  else {
    const s = await statfs(vault.dir)
    if (s.bavail * s.bsize < 32 * 1024 * 1024 + bytes.length + 28) throw Error('STORAGE')
    db.prepare('INSERT INTO object_cleanup VALUES(?)').run(key)
    activeObjects(db).add(key)
  }
  let linked = false
  try {
    if (!prior) await publish(vault, accountId, bytes, key)
    const saved = db
      .transaction(() => {
        if ((match.get(accountId, hash) ?? null) !== (prior ?? null)) throw Error('CONFLICT')
        if (!prior) {
          db.prepare("INSERT INTO blobs VALUES(?,?,?,?,?,'keep',?,?)").run(
            accountId,
            added.blobId,
            key,
            hash,
            bytes.length,
            Date.now(),
            Date.now()
          )
          db.prepare('DELETE FROM object_cleanup WHERE object_key=?').run(key)
        }
        return saveDraft(db, draft, added)
      })
      .immediate()
    linked = true
    return loadDraft(db, saved)!
  } finally {
    activeObjects(db).delete(key)
    if (!linked && !prior) {
      await discard(vault, key)
      db.prepare('DELETE FROM object_cleanup WHERE object_key=?').run(key)
    }
  }
}
export function strip({ parts, original, identities, ...draft }: DraftView) {
  return draft
}
