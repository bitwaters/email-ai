import { reconcile, redraft, stop } from './sent.ts'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Vault } from '../storage/database.ts'
import { cancel, list, advance, view, submit, confirm } from './outbox.ts'
import { fail, type Operation, type Response } from '../../shared/accounts.ts'
export function isDelivery(op: Operation): op is Extract<Operation, { kind: `outbox:${string}` }> {
  return op.kind.startsWith('outbox:')
}
export function delivery(db: Database.Database, vault: Vault, online: () => boolean) {
  let active = false
  async function tick() {
    if (active) return
    active = true
    try {
      const due = db
        .prepare(
          "SELECT account_id AS accountId,id FROM outbox WHERE state IN ('undo','ready','offline') AND stopped_at IS NULL ORDER BY created_at"
        )
        .all() as { accountId: string; id: string }[]
      for (const ref of due) {
        try {
          const p = await advance(db, vault, ref, online(), Date.now())
          if (p && online()) {
            const done = await submit(db, vault, ref, { online })
            if (['partial', 'accepted', 'unknown'].includes(done.state))
              reconcile(db, ref, { providerSaved: true })
          }
        } catch {
          db.prepare(
            "UPDATE outbox SET state='confirm',revision=revision+1 WHERE account_id=? AND id=? AND state='ready'"
          ).run(ref.accountId, ref.id)
        }
      }
    } finally {
      active = false
    }
  }
  async function dispatch(
    op: Extract<Operation, { kind: `outbox:${string}` }>,
    approval: string
  ): Promise<Response> {
    try {
      switch (op.kind) {
        case 'outbox:reconcile':
        case 'outbox:repairCopy': {
          if (!online() || view(db, op.input).revision !== op.input.revision) throw Error('CONFLICT')
          reconcile(db, op.input)
          return { ok: true, value: { jobId: randomUUID() } }
        }
        case 'outbox:stopTracking':
          return { ok: true, value: stop(db, op.input.send, approval === 'stop') }
        case 'outbox:redraft':
          return { ok: true, value: redraft(db, op.input) }
        case 'outbox:confirm': {
          const { approvalId, ...choice } = op.input
          return { ok: true, value: await confirm(db, vault, choice, approval) }
        }
        case 'outbox:list':
          return { ok: true, value: list(db, op.input.accountId) }
        case 'outbox:get':
          return { ok: true, value: view(db, op.input) }
        case 'outbox:cancel':
          return { ok: true, value: cancel(db, op.input) }
      }
    } catch {
      return fail('CONFLICT')
    }
  }
  return { dispatch, tick }
}
