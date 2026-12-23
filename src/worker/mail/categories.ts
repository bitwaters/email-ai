import type Database from 'better-sqlite3'
import { fail, type Operation, type Response } from '../../shared/accounts.ts'
import { ruleState } from '../../shared/categories.ts'
export function categories(db: Database.Database) {
  const row = db
    .prepare(
      "SELECT revision,value_json FROM rules WHERE id='labels' AND kind='category' AND account_id IS NULL"
    )
    .get() as { revision: number; value_json: string } | undefined
  return ruleState.parse(
    row
      ? { revision: row.revision, data: JSON.parse(row.value_json) }
      : { revision: 0, data: { categories: [] } }
  )
}
export function rules(
  db: Database.Database,
  op: Extract<Operation, { kind: 'settings:get' | 'settings:update' }>
): Response {
  const current = categories(db)
  if (op.kind === 'settings:get') return { ok: true, value: current }
  const { revision, patch } = op.input
  if (revision !== current.revision) return fail('CONFLICT')
  db.prepare(
    `INSERT INTO rules VALUES('labels',NULL,'category','{"version":1,"local":true}',?,?,1)
 ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision`
  ).run(JSON.stringify(patch), revision + 1)
  return { ok: true, value: { revision: revision + 1 } }
}
