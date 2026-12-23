import type Database from 'better-sqlite3'
import { z } from 'zod'
import { decoded, identityStore, location, MailConflict } from './identity.ts'

const scope = location.omit({ remoteId: true })
export type FolderScope = z.infer<typeof scope>
const id = location.shape.remoteId
const item = z.strictObject({ remoteId: id, data: z.unknown() })
const token = z.string().min(1).max(16384)
export const pageSchema = scope.extend({
  after: token.nullable(),
  next: token,
  final: z.boolean(),
  verifiedEmpty: z.boolean().optional(),
  expected: z.array(id).max(1000),
  items: z.array(item).max(1000)
})
export type Page = z.infer<typeof pageSchema>
const progress = z.strictObject({
  version: z.literal(1),
  token: token.nullable(),
  terminal: z.boolean()
})
type Checkpoint = { generation: string; cursor_json: string; backfill_done: number }

// Networking and MIME decoding happen outside the transaction. The declared
// inventory comes from the listing, independently of the FETCH response.
export function pageStore(db: Database.Database, prior?: import('./identity.ts').MoveProof) {
  const identities = identityStore(db, prior)
  const failure =
    db.prepare(`INSERT INTO sync_failures(account_id,folder_id,generation,remote_id,code,attempts)
 VALUES(?,?,?,?,?,1) ON CONFLICT(account_id,folder_id,generation,remote_id)
 DO UPDATE SET attempts=attempts+1,code=excluded.code`)
  const clear = db.prepare(
    'DELETE FROM sync_failures WHERE account_id=? AND folder_id=? AND generation=? AND remote_id=?'
  )
  const failed = db
    .prepare('SELECT count(*) FROM sync_failures WHERE account_id=? AND folder_id=? AND generation=?')
    .pluck()
  const retryable = db.prepare(
    'SELECT 1 FROM sync_failures WHERE account_id=? AND folder_id=? AND generation=? AND remote_id=?'
  )
  const get = db.prepare(
    'SELECT generation,cursor_json,backfill_done FROM sync_checkpoints WHERE account_id=? AND folder_id=?'
  )
  const freeze = db.prepare(`INSERT INTO sync_checkpoints VALUES(?,?,?,?,?,0,NULL)
  ON CONFLICT(account_id,folder_id) DO UPDATE SET generation=excluded.generation,cursor_json=excluded.cursor_json,
  covered_json=excluded.covered_json,backfill_done=0,last_reconciled_at=NULL`)
  const save =
    db.prepare(`INSERT INTO sync_checkpoints(account_id,folder_id,generation,cursor_json,covered_json,backfill_done,last_reconciled_at)
  VALUES(?,?,?,?,?,?,?) ON CONFLICT(account_id,folder_id) DO UPDATE SET
  cursor_json=excluded.cursor_json, covered_json=excluded.covered_json,backfill_done=excluded.backfill_done,
  last_reconciled_at=COALESCE(excluded.last_reconciled_at,sync_checkpoints.last_reconciled_at)`)
  function status(accountId: string, folderId: string) {
    const row = get.get(accountId, folderId) as Checkpoint | undefined
    if (!row) return undefined
    const cursor = progress.parse(JSON.parse(row.cursor_json))
    return {
      generation: row.generation,
      after: cursor.token,
      terminal: cursor.terminal,
      complete: !!row.backfill_done,
      failed: Number(failed.get(accountId, folderId, row.generation))
    }
  }
  function apply(
    folder: FolderScope,
    expected: string[],
    items: z.infer<typeof item>[],
    next: string | null,
    final: boolean
  ) {
    const { accountId, folderId, generation } = folder
    const key = [accountId, folderId, generation] as const
    const write = identities.bind(accountId, folderId)
    const received = new Map(items.map((entry) => [entry.remoteId, entry.data]))
    const requested = new Set(expected)
    if (
      requested.size !== expected.length ||
      received.size !== items.length ||
      items.some((m) => !requested.has(m.remoteId))
    )
      throw Error('INVENTORY')
    for (const remoteId of expected) {
      const parse = decoded.safeParse(received.get(remoteId))
      if (!parse.success) {
        failure.run(...key, remoteId, received.has(remoteId) ? 'PARSE' : 'MISSING')
        continue
      }
      try {
        write({ accountId, folderId, generation, remoteId }, parse.data)
        clear.run(...key, remoteId)
      } catch (error) {
        // Identity conflicts are detected before any mutation. SQL and storage
        // failures must abort the entire page, never be treated as bad mail.
        if (!(error instanceof MailConflict)) throw error
        failure.run(...key, remoteId, error.message)
      }
    }
    const holes = Number(failed.get(...key))
    const complete = final && holes === 0
    const cursor = JSON.stringify({ version: 1, token: next, terminal: final })
    save.run(
      ...key,
      cursor,
      JSON.stringify({ version: 1, holes }),
      Number(complete),
      complete ? Date.now() : null
    )
    return { generation, after: next, terminal: final, complete, failed: holes }
  }
  // Only the protocol adapter may explicitly open a new generation.
  const begin = db.transaction((input: FolderScope, previous: string | undefined) => {
    const { accountId, folderId, generation } = scope.parse(input)
    const old = status(accountId, folderId)
    if (old?.generation !== previous) throw Error('GENERATION')
    identities.bind(accountId, folderId)
    const token = old?.generation === generation ? old.after : null
    freeze.run(
      accountId,
      folderId,
      generation,
      JSON.stringify({ version: 1, token, terminal: false }),
      JSON.stringify({ version: 1, scanning: true })
    )
    return token
  })
  const commit = db.transaction((page: Page) => {
    const { accountId, folderId, generation, after, next, expected, items, final, verifiedEmpty } =
      pageSchema.parse(page)
    const old = status(accountId, folderId)
    if (old && old.generation !== generation) throw Error('GENERATION')
    if ((old?.after ?? null) !== after || next === after) throw Error('STALE_PAGE')
    if (!expected.length && !verifiedEmpty) throw Error('UNVERIFIED_EMPTY')
    return apply({ accountId, folderId, generation }, expected, items, next, final)
  })
  const retry = db.transaction((input: FolderScope, values: z.infer<typeof item>[]) => {
    const folder = scope.parse(input)
    const { accountId, folderId, generation } = folder
    const checkpoint = status(accountId, folderId)
    if (!checkpoint || checkpoint.generation !== generation) throw Error('GENERATION')
    const items = z.array(item).min(1).max(1000).parse(values)
    const ids = items.map((row) => row.remoteId)
    if (!ids.every((id) => retryable.get(accountId, folderId, generation, id))) throw Error('NOT_FAILED')
    return apply(folder, ids, items, checkpoint.after, checkpoint.terminal)
  })
  return { begin: begin.immediate, commit: commit.immediate, retry: retry.immediate, status }
}
