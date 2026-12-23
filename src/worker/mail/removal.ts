import { randomUUID, createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { z } from 'zod'
import type { Plan, removeInput } from '../../shared/removal.ts'
import { fail, type Response } from '../../shared/accounts.ts'

type Dependencies = {
  disconnect: (id: string) => Promise<void>
  cleanup: () => Promise<void>
  purge: (id: string) => void
}
export function removalService(db: Database.Database, owner: Dependencies) {
  const plans = new Map<string, { plan: Plan; signature: string; until: number }>()
  const get = db.prepare('SELECT revision,disconnected FROM accounts WHERE id=?')
  const count = (sql: string, id: string) => Number(db.prepare(sql).pluck().get(id))
  const pending = db.prepare("SELECT account_id FROM index_changes WHERE op='purge_account'").pluck()
  function snapshot(accountId: string, revision: number, planId: string) {
    const plan: Plan = {
      accountId,
      revision,
      planId,
      localDrafts: count('SELECT count(DISTINCT id) FROM drafts WHERE account_id=?', accountId),
      localArchives: count(
        'SELECT count(*) FROM messages WHERE account_id=? AND local_archived=1',
        accountId
      ),
      localMessages: count(
        "SELECT count(*) FROM messages WHERE account_id=? AND content_state<>'removed'",
        accountId
      ),
      localFiles: count('SELECT count(*) FROM blobs WHERE account_id=?', accountId),
      pendingChanges: count(
        "SELECT count(*) FROM pending_operations WHERE account_id=? AND state NOT IN ('done','superseded')",
        accountId
      ),
      affectedSearches: count(
        "SELECT count(*) FROM saved_searches WHERE EXISTS(SELECT 1 FROM json_each(filter_json,'$.accountIds') WHERE value=?)",
        accountId
      ),
      unresolvedSends: count(
        `SELECT count(*) FROM outbox o WHERE account_id=? AND stopped_at IS NULL AND
       (state IN ('unknown','submitting') OR EXISTS(SELECT 1 FROM outbox_recipients r WHERE r.account_id=o.account_id AND r.send_id=o.id AND result='unknown'))`,
        accountId
      ),
      stoppedSends: count(
        'SELECT count(*) FROM outbox WHERE account_id=? AND stopped_at IS NOT NULL',
        accountId
      ),
      pendingCharges: count(
        "SELECT count(*) FROM ai_usage WHERE account_id=? AND state IN ('calling','unknown')",
        accountId
      )
    }
    // Counts alone cannot detect replaced drafts or changes to the same number
    // of files. Stream only identifiers and revisions, never message bodies.
    const evidence = createHash('sha256').update(JSON.stringify(plan))
    for (const sql of [
      'SELECT id,revision,state FROM memories WHERE account_id=? ORDER BY id,revision',
      'SELECT id,state,cost_micro,reserved_micro FROM ai_usage WHERE account_id=? ORDER BY id',
      'SELECT id,revision,local_archived,keep_local,content_state FROM messages WHERE account_id=? ORDER BY id',
      'SELECT id,revision,state,stopped_at FROM outbox WHERE account_id=? ORDER BY id',
      'SELECT id,revision FROM drafts WHERE account_id=? ORDER BY id,revision',
      'SELECT draft_id,revision,part_id,blob_id FROM draft_attachments WHERE account_id=? ORDER BY draft_id,revision,part_id',
      'SELECT id,retention FROM blobs WHERE account_id=? ORDER BY id',
      "SELECT id,updated_at,filter_json FROM saved_searches WHERE EXISTS(SELECT 1 FROM json_each(filter_json,'$.accountIds') WHERE value=?) ORDER BY id",
      "SELECT id,state FROM pending_operations WHERE account_id=? AND state NOT IN ('done','superseded') ORDER BY id"
    ]) {
      evidence.update(sql)
      for (const row of db.prepare(sql).raw().iterate(accountId)) evidence.update(JSON.stringify(row))
    }
    return { plan, signature: evidence.digest('hex') }
  }
  function inspect(accountId: string): Response {
    const account = get.get(accountId) as { revision: number } | undefined
    if (!account) return fail('POLICY')
    const entry = snapshot(accountId, account.revision, randomUUID())
    plans.set(accountId, { ...entry, until: Date.now() + 120000 })
    return { ok: true, value: entry.plan }
  }
  const commit = db.transaction((accountId: string) => {
    // Durable cleanup is queued before dropping references. No mail command
    // is issued here. A pinned backup prevents collection of its objects.
    db.prepare(
      'INSERT OR IGNORE INTO object_cleanup SELECT object_key FROM blobs WHERE account_id=?'
    ).run(accountId)
    db.prepare(
      "UPDATE ai_usage SET state='settled',cost_micro=0 WHERE account_id=? AND state='held'"
    ).run(accountId)
    db.prepare('DELETE FROM outbox WHERE account_id=?').run(accountId)
    db.prepare('DELETE FROM drafts WHERE account_id=?').run(accountId)
    db.prepare(
      `DELETE FROM memories WHERE account_id=? OR EXISTS(SELECT 1 FROM json_tree(scope_json) WHERE value=?)`
    ).run(accountId, accountId)
    db.prepare(
      `DELETE FROM rules WHERE account_id=? OR EXISTS(SELECT 1 FROM json_tree(scope_json) WHERE value=?)`
    ).run(accountId, accountId)
    db.prepare('DELETE FROM index_changes WHERE account_id=?').run(accountId)
    db.prepare(
      "INSERT INTO index_changes(account_id,object_key,revision,op) VALUES(?,'account',1,'purge_account')"
    ).run(accountId)
    if (!db.prepare('DELETE FROM accounts WHERE id=? AND disconnected=1').run(accountId).changes)
      throw Error('CONFLICT')
    db.prepare("DELETE FROM budget_carry WHERE budget_day<strftime('%Y-%m-01','now')").run()
  })
  async function resume() {
    let complete = true
    for (const id of pending.all() as string[]) {
      try {
        owner.purge(id)
        await owner.cleanup()
        if (db.prepare('SELECT 1 FROM object_cleanup LIMIT 1').get()) {
          complete = false
          continue
        }
        db.prepare("DELETE FROM index_changes WHERE account_id=? AND op='purge_account'").run(id)
      } catch {
        complete = false
      }
    }
    return complete
  }
  async function remove(input: z.infer<typeof removeInput>): Promise<Response> {
    const { accountId, action, planId } = input
    const entry = plans.get(accountId)
    plans.delete(accountId)
    const row = get.get(accountId) as { revision: number; disconnected: number } | undefined
    if (
      !row ||
      !entry ||
      entry.plan.planId !== planId ||
      entry.until <= Date.now() ||
      entry.plan.revision !== row.revision
    )
      return fail('POLICY')
    if (snapshot(accountId, row.revision, planId).signature !== entry.signature) return fail('CONFLICT')
    if (
      action === 'purgeLocal' &&
      (entry.plan.unresolvedSends ||
        db.prepare("SELECT 1 FROM ai_usage WHERE account_id=? AND state='calling'").get(accountId) ||
        db.prepare('SELECT 1 FROM backup_points WHERE pinned=1').get())
    )
      return fail('POLICY')
    db.transaction(() => {
      if (!row.disconnected)
        db.prepare(
          'UPDATE accounts SET disconnected=1,secret_ref=NULL,revision=revision+1 WHERE id=?'
        ).run(accountId)
      db.prepare(
        "UPDATE outbox SET state='confirm',revision=revision+1 WHERE account_id=? AND stopped_at IS NULL AND state IN ('undo','offline','ready')"
      ).run(accountId)
    }).immediate()
    const paused = snapshot(accountId, row.revision, planId).signature
    await owner.disconnect(accountId)
    if (action === 'purgeLocal') {
      if (snapshot(accountId, row.revision, planId).signature !== paused) return fail('CONFLICT')
      if (
        entry.plan.unresolvedSends ||
        db.prepare("SELECT 1 FROM ai_usage WHERE account_id=? AND state='calling'").get(accountId) ||
        db
          .prepare("SELECT 1 FROM pending_operations WHERE account_id=? AND state='checking'")
          .get(accountId)
      )
        return fail('POLICY')
      try {
        commit.immediate(accountId)
      } catch {
        return fail('STORAGE')
      }
      if (!(await resume())) return fail('NEEDS_REVIEW')
    }
    return { ok: true, value: { jobId: randomUUID() } }
  }
  return { inspect, remove, resume }
}
