import type Database from 'better-sqlite3'
import type { Ref } from '../../shared/messages.ts'
import type { Vault } from '../storage/database.ts'
import { readObject, digest } from '../storage/objects.ts'
import { limits, reasons, type Finding } from '../../shared/attachments.ts'
import { inspect } from './inspect.ts'
import { event } from './risk.ts'

type FileRow = {
  id: string
  message_id: string
  filename: string
  mime: string
  size_bytes: number
  state: string
  object_key: string | null
  digest: string | null
  retention: string | null
  actual: number | null
  verified_at: number | null
  extraction_json: string | null
}
const query = `SELECT a.id,a.message_id,a.filename,a.mime,a.size_bytes,a.state,a.extraction_json,b.object_key,b.digest,b.retention,b.size_bytes AS actual,b.verified_at
 FROM attachments a LEFT JOIN blobs b ON a.account_id=b.account_id AND a.blob_id=b.id
 WHERE a.kind='attachment' AND a.account_id=? `
export function fileList(db: Database.Database, ref: Ref) {
  const rows = db
    .prepare(query + 'AND a.message_id=? ORDER BY a.part_id')
    .all(ref.accountId, ref.id) as FileRow[]
  return rows.map((row) => {
    const cache = row.extraction_json && JSON.parse(row.extraction_json)
    const result: Finding =
      cache?.digest === row.digest && Object.hasOwn(reasons, cache?.finding) ? cache.finding : 'unknown'
    return {
      accountId: ref.accountId,
      id: row.id,
      kind: 'attachment',
      name: row.filename ?? '附件',
      bytes: row.size_bytes ?? undefined,
      state: row.state === 'available' && row.retention === 'keep' ? 'kept' : row.state,
      risk: reasons[result]
    }
  })
}

export async function fileAction(
  db: Database.Database,
  vault: Vault,
  part: Ref,
  action: 'preview' | 'saveAs',
  probe: typeof inspect = inspect
) {
  const row = db.prepare(query + 'AND a.id=?').get(part.accountId, part.id) as FileRow | undefined
  if (!row || !row.object_key || !row.digest || row.actual === null || row.verified_at === null)
    return { error: 'POLICY' } as const
  const policy = db
    .prepare("SELECT json_extract(policy_json,'$.review') FROM messages WHERE account_id=? AND id=?")
    .pluck()
  const params = [part.accountId, row.message_id]
  if (
    action === 'preview' &&
    (policy.get(...params) === 'quarantine' || row.state === 'quarantine' || row.state === 'save_only')
  )
    return { error: 'POLICY' } as const
  let finding: Finding = 'unknown'
  let bytes = Buffer.alloc(0) as Buffer
  if (row.actual > limits.file) finding = 'limit'
  else {
    try {
      bytes = await readObject(vault, part.accountId, row.object_key)
      if (bytes.length !== row.actual || digest(bytes) !== row.digest) finding = 'damaged'
      else
        finding = await probe(row.filename ?? '', row.mime ?? '', bytes).catch(
          () => 'interrupted' as const
        )
    } catch {
      finding = 'damaged'
    }
  }
  const current = db.prepare(query + 'AND a.id=?').get(part.accountId, part.id) as FileRow | undefined
  if (
    !current ||
    current.message_id !== row.message_id ||
    current.digest !== row.digest ||
    current.verified_at === null
  )
    return { error: 'POLICY' } as const
  const state =
    row.state === 'quarantine'
      ? 'quarantine'
      : row.state === 'save_only'
        ? 'save_only'
        : finding === 'text'
          ? 'available'
          : finding === 'save' || finding === 'unknown' || finding === 'interrupted'
            ? 'save_only'
            : 'quarantine'
  db.transaction(() => {
    db.prepare('UPDATE attachments SET state=?,extraction_json=? WHERE account_id=? AND id=?').run(
      state,
      JSON.stringify({
        ...(finding === 'save' &&
        row.extraction_json &&
        JSON.parse(row.extraction_json).digest === row.digest
          ? JSON.parse(row.extraction_json)
          : {}),
        version: 1,
        digest: row.digest,
        finding
      }),
      part.accountId,
      part.id
    )
    db.prepare('UPDATE blobs SET last_access_at=? WHERE account_id=? AND object_key=?').run(
      Date.now(),
      part.accountId,
      row.object_key
    )
    event(db, { accountId: part.accountId, id: row.message_id }, 'file.' + finding)
  })()
  if (finding === 'damaged' || row.actual > limits.file) return { error: 'STORAGE' } as const
  if (action === 'preview' && (finding !== 'text' || policy.get(...params) === 'quarantine'))
    return { error: 'UNSUPPORTED' } as const
  return {
    file: {
      part,
      messageId: row.message_id,
      action,
      name: row.filename ?? '附件',
      bytes: Uint8Array.from(bytes),
      finding
    }
  }
}
