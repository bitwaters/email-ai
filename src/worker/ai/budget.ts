import { setPolicy } from './access.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { DB, Job, Prepared } from './gateway.ts'
// Prices and limits are integer micro-CNY. There is no conversion from an unknown currency.
const amount = z.int().min(0).max(1_000_000_000_000)
import { limits } from '../../shared/ai.ts'
const rate = z.strictObject({ input: amount, output: amount, version: z.string().min(1).max(40) })
const tokens = z.strictObject({ input: z.int().nonnegative(), output: z.int().nonnegative() })
export type Price = z.infer<typeof rate>
export function config(db: DB) {
  const get = (key: string) =>
    db.prepare('SELECT value_json FROM settings WHERE key=?').pluck().get(key) as string | undefined
  const review = get('budget-review')
  return {
    caps: limits.parse(JSON.parse(get('budget') ?? '{}')),
    reviewAt: review ? Number(review) : null
  }
}
export function saveLimits(db: DB, input: unknown) {
  db.prepare(
    "INSERT INTO settings VALUES('budget',?,1) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,revision=revision+1"
  ).run(JSON.stringify(limits.parse(input)))
}
const dayKey = (time: number) => new Date(time).toISOString().slice(0, 10)
export function totals(db: DB, at = Date.now()) {
  const day = dayKey(at)
  const rows =
    db.prepare(`SELECT coalesce(sum(CASE WHEN d=? THEN amount ELSE 0 END),0) day, coalesce(sum(amount),0) month FROM (
 SELECT budget_day d, coalesce(cost_micro,reserved_micro) amount FROM ai_usage WHERE currency='CNY' AND budget_day LIKE ?
 UNION ALL SELECT budget_day,amount_micro FROM budget_carry WHERE currency='CNY' AND budget_day LIKE ?)`)
  const month = day.slice(0, 7) + '%'
  return rows.get(day, month, month) as { day: number; month: number }
}
export function estimate(p: Prepared) {
  const price = rate.safeParse(p.model.price)
  if (!price.success) throw Error('BUDGET')
  const { input, output } = price.data
  // Conservative upper bound for the local fixtures including their request envelope.
  const maximum = (Buffer.byteLength(JSON.stringify(p.input)) + 64) * input + p.input.maxOutput * output
  if (!amount.safeParse(maximum).success) throw Error('BUDGET')
  return maximum
}
export function reserve(db: DB, id: string, j: Job, p: Prepared, at = Date.now()) {
  const charge = randomUUID()
  db.transaction(() => {
    const { caps, reviewAt } = config(db)
    const max = estimate(p)
    const used = totals(db, at)
    const held = j.mode === 'manual' ? 0 : caps.manualReserve
    if (
      max > 0 &&
      (reviewAt !== null ||
        max > caps.single ||
        (j.mode === 'initial' && max > caps.initial) ||
        used.day + held + max > caps.day ||
        used.month + held + max > caps.month)
    )
      throw Error('BUDGET')
    const classes = {
      mode: j.mode,
      classes: [
        ...new Set([
          ...p.input.blocks.map((b) => b.form ?? 'text'),
          ...(p.input.memory ? ['memory'] : [])
        ])
      ],
      masked: JSON.stringify(p.input).includes('⟦隐去')
    }
    db.prepare("INSERT INTO ai_usage VALUES(?,?,?,?,?,?,? ,?,'CNY',?,NULL,?,NULL,'held',?)").run(
      charge,
      j.accountId,
      id,
      at,
      p.model.local ? 'local' : 'simulated',
      p.model.id,
      j.task,
      dayKey(at),
      JSON.stringify(p.model.price),
      max,
      JSON.stringify(classes)
    )
  }).immediate()
  return charge
}
export function begin(db: DB, charge: string) {
  if (!db.prepare("UPDATE ai_usage SET state='calling' WHERE id=? AND state='held'").run(charge).changes)
    throw Error('STALE')
}
export function settle(db: DB, charge: string, status: 'unknown' | 'unused' | 'used', raw?: unknown) {
  const row = db
    .prepare(
      "SELECT pricing_json,reserved_micro FROM ai_usage WHERE id=? AND state IN ('held','calling')"
    )
    .get(charge) as { pricing_json: string; reserved_micro: number } | undefined
  if (!row) return
  const price = rate.parse(JSON.parse(row.pricing_json))
  const usage = tokens.safeParse(raw)
  let cost: number | null = null
  if (status === 'unused' || row.reserved_micro === 0) cost = 0
  else if (status === 'used' && usage.success) {
    const value = usage.data.input * price.input + usage.data.output * price.output
    if (Number.isSafeInteger(value)) cost = value
  }
  db.prepare('UPDATE ai_usage SET state=?,tokens_json=?,cost_micro=? WHERE id=?').run(
    cost === null ? 'unknown' : 'settled',
    usage.success ? JSON.stringify(usage.data) : null,
    cost,
    charge
  )
}
export function recoverBilling(db: DB, restore = false) {
  db.transaction(() => {
    // A crash cannot incur a charge on a free on-device model. Preserve the
    // unknown-charge barrier for every other call, including interrupted paid work.
    db.exec(`UPDATE ai_usage SET state='settled',cost_micro=0 WHERE state='held'
 OR (provider='local' AND reserved_micro=0 AND state IN ('calling','unknown'));
 UPDATE ai_usage SET state='unknown' WHERE state='calling';
 UPDATE ai_jobs SET state='cancelled',error_code='INTERRUPTED' WHERE state IN ('queued','running');`)
    if (restore) {
      db.prepare("INSERT OR IGNORE INTO settings VALUES('budget-review',?,1)").run(String(Date.now()))
      db.exec('DELETE FROM ai_results')
      const accounts = db
        .prepare("SELECT account_id FROM rules WHERE kind='ai' AND account_id IS NOT NULL")
        .pluck()
        .all() as string[]
      for (const a of accounts)
        setPolicy(
          db,
          a,
          {
            enabled: false,
            automatic: false,
            vector: false,
            initial: false,
            providers: [],
            allowParts: []
          },
          false
        )
    }
  })()
}
// Only a definite pre-submission failure or explicit rate rejection may be retried.
export class NotSubmitted extends Error {
  delay: number
  constructor(code: 'RATE' | 'NETWORK' | 'AUTH', delay = 0) {
    super(code)
    this.delay = delay
  }
}
