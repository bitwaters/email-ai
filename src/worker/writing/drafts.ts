import { parts, describe, bindParts, type BoundPart } from './parts.ts'
import type Database from 'better-sqlite3'
import { type DraftContent, type DraftView, draftView, content } from '../../shared/writing.ts'
import { identity, create } from './compose.ts'
import type { Ref } from '../../shared/messages.ts'
type DB = Database.Database
export function head(db: DB, { accountId, id }: Ref) {
  return Number(
    db
      .prepare('SELECT coalesce(max(revision),0) FROM drafts WHERE account_id=? AND id=?')
      .pluck()
      .get(accountId, id)
  )
}
export function loadDraft(db: DB, ref: Ref & { revision?: number }) {
  const { accountId, id } = ref
  const sender = identity(db, accountId)
  if (!sender) return
  const revision = ref.revision ?? head(db, ref)
  const row = db
    .prepare('SELECT * FROM drafts WHERE account_id=? AND id=? AND revision=?')
    .get(accountId, id, revision) as
    | {
        mode: string
        ref_message_id: string | null
        envelope_json: string
        editor_json: string
        private_json: string
      }
    | undefined
  if (!row) return
  const state = JSON.parse(row.private_json)
  return draftView.parse({
    parts: parts(db, { accountId, id, revision }).map(describe),
    accountId,
    id,
    revision,
    mode: row.mode,
    ...(row.ref_message_id ? { source: { accountId, id: row.ref_message_id } } : {}),
    identities: sender.identities,
    ...(state.original ? { original: state.original } : {}),
    envelope: JSON.parse(row.envelope_json),
    editor: JSON.parse(row.editor_json),
    privateState: state.local,
    attachments: db
      .prepare(
        'SELECT part_id AS id,account_id AS accountId FROM draft_attachments WHERE account_id=? AND draft_id=? AND revision=? ORDER BY rowid'
      )
      .all(accountId, id, revision)
  })
}
export function saveDraft(db: DB, raw: DraftContent, extra?: BoundPart) {
  const d = content.parse(raw)
  const { accountId, id, revision, mode, source, envelope, editor, privateState } = d
  const sender = identity(db, accountId)
  if (!sender || !sender.identities.includes(envelope.identityId)) throw Error('POLICY')
  if (JSON.stringify(d).length > 4000000) throw Error('INPUT')
  return db
    .transaction(() => {
      if (
        revision &&
        db
          .prepare(
            "SELECT 1 FROM outbox WHERE account_id=? AND draft_id=? AND draft_revision=? AND state IN ('undo','offline','ready','confirm','submitting') AND superseded=0"
          )
          .get(accountId, id, revision)
      )
        throw Error('CONFLICT')
      if (revision !== head(db, d)) throw Error('CONFLICT')
      const base = revision ? loadDraft(db, d) : create(db, { accountId, mode, source })
      if (
        !base ||
        base.mode !== mode ||
        base.source?.id !== source?.id ||
        (source && source.accountId !== accountId)
      )
        throw Error('POLICY')

      db.prepare('INSERT INTO drafts VALUES(?,?,?,?,?,?,?,?,NULL,?)').run(
        accountId,
        id,
        revision + 1,
        mode,
        source?.id ?? null,
        JSON.stringify(envelope),
        JSON.stringify(editor),
        JSON.stringify({ local: privateState, original: base.original }),
        Date.now()
      )
      bindParts(db, d, extra)
      return { accountId, id, revision: revision + 1 }
    })
    .immediate()
}
export function drafts(db: DB, ids?: string[]) {
  if (ids && !ids.length) throw Error('POLICY')
  const items = db
    .prepare(
      `SELECT account_id AS accountId,id,revision,json_extract(envelope_json,'$.subject') AS subject,updated_at AS updatedAt
 FROM drafts d WHERE NOT EXISTS(SELECT 1 FROM outbox o WHERE o.account_id=d.account_id AND o.draft_id=d.id AND o.draft_revision=d.revision) AND revision=(SELECT max(revision) FROM drafts WHERE account_id=d.account_id AND id=d.id)
 AND (? IS NULL OR account_id IN (SELECT value FROM json_each(?))) ORDER BY updated_at DESC,account_id,id`
    )
    .all(ids ? 1 : null, JSON.stringify(ids ?? []))
  return { items, incomplete: false }
}
