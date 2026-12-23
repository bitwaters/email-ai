import { setTimeout as wait } from 'node:timers/promises'
import { begin, reserve, settle, NotSubmitted, type Price } from './budget.ts'
import type Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'

export type DB = Database.Database
export type Job = {
  draft?: import('../../shared/language.ts').Write
  accountId: string
  task: 'analysis' | 'writing' | 'review' | 'translation' | 'backtranslation' | 'vector' | 'vision'
  sources: {
    id: string
    revision: number
    part?: { id: string; form: 'fragment' | 'original' | 'image' }
  }[]
  mode: 'manual' | 'automatic' | 'initial'
  target?: string
  instruction?: string
  tone?: string
  model?: string
  intent?: string
  termChoice?: string
  session?: string
  noRead?: boolean
  noWrite?: boolean
  temporary?: boolean
}
export type Profile = {
  id: string
  version: string
  local: boolean
  price?: Price
  text: boolean
  structured: boolean
  usage: boolean
  image: boolean
  files: boolean
  vector?: { space: string; dimensions: number }
  maxBytes: number
  maxOutput: number
}
export type Payload = {
  operation?: string
  context?: string[]
  memory?: { category: string; text: string }[]
  task: Job['task']
  blocks: { blockId: string; text: string; form?: string }[]
  instruction?: string
  target?: string
  tone?: string
  structured: boolean
  maxOutput: number
}
export type Prepared = {
  contentKey?: string
  model: Profile
  input: Payload
  stamp: unknown
  priority: number
  restore?: (s: string) => string
}
export type Invoke = (
  model: string,
  input: Payload,
  signal: AbortSignal
) => Promise<{ candidate: unknown; usage?: { input: number; output: number } }>
export const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
export function role(task: Job['task']) {
  switch (task) {
    case 'translation':
    case 'backtranslation':
      return 'translate'
    case 'review':
    case 'writing':
      return 'enhanced'
    case 'vision':
    case 'vector':
      return task
    default:
      return 'daily'
  }
}
const text = z.string().trim().min(1).max(4096)
const pair = z.strictObject({ blockId: text, translated: text })
const evidence = z.strictObject({ blockId: text, quote: text })
const action = z.strictObject({
  type: z.enum(['request', 'promise', 'waiting', 'possibleCompletion', 'notice']),
  actor: text,
  action: text,
  timeText: text.optional(),
  uncertain: z.boolean(),
  evidence: z.array(evidence).min(1).max(8)
})
const analysis = z.strictObject({
  kind: z.literal('analysis'),
  title: text.max(160),
  bullets: z.array(text).max(10),
  category: text.max(80).optional(),
  items: z.array(action).max(32)
})
const translation = z.strictObject({
  kind: z.literal('translation'),
  pairs: z.array(pair).min(1).max(128)
})
const writing = z.strictObject({
  kind: z.literal('writing'),
  changes: z.array(z.strictObject({ blockId: text, text })).max(128),
  missing: z.array(text).max(32),
  differences: z.array(text).max(32)
})
function validText(p: Prepared, id: string, s: string) {
  const block = p.input.blocks.find((b) => b.blockId === id)!
  const tokens = (v: string) => v.match(/⟦[^⟧]*⟧/g) ?? []
  const isSeed =
    p.input.blocks[0] === block &&
    ['revise', 'compose', 'pointReply', 'reply'].includes(p.input.operation ?? '')
  const original = (isSeed ? p.input.instruction : '') || block.text
  if (hash(tokens(original)) !== hash(tokens(s)) || /<\/?[a-z][^>]*>|```/i.test(s)) throw Error('OUTPUT')
}
function validate(p: Prepared, raw: unknown) {
  const { blocks, task } = p.input
  const sameBlocks = (ids: string[]) => {
    if (
      ids.length !== blocks.length ||
      new Set(ids).size !== blocks.length ||
      blocks.some((b) => !ids.includes(b.blockId))
    )
      throw Error('OUTPUT')
  }
  try {
    if (task === 'vector') {
      const v = p.model.vector!
      return z
        .strictObject({
          kind: z.literal('vector'),
          space: z.literal(v.space),
          vectors: z.array(z.array(z.number().finite()).length(v.dimensions)).length(blocks.length)
        })
        .parse(raw)
    }
    if (task === 'translation' || task === 'backtranslation') {
      const out = translation.parse(raw)
      sameBlocks(out.pairs.map((x) => x.blockId))
      for (const b of out.pairs) validText(p, b.blockId, b.translated)
      return out
    }
    if (task === 'writing' || task === 'review') {
      const out = writing.parse(raw)
      sameBlocks(out.changes.map((x) => x.blockId))
      for (const b of out.changes) validText(p, b.blockId, b.text)
      return out
    }
    const out = analysis.parse(raw)
    // A suggestion can never establish approval or upgrade a conditional commitment.
    const claims = [out.title, ...out.bullets, ...out.items.map((i) => i.action)].join(' ')
    const original = blocks.map((b) => b.text).join(' ')
    if (
      /待.{0,12}确认|预计|尚未批准|未获批|pending approval/i.test(original) &&
      /已批准|保证|正式获批|guaranteed|was approved/i.test(claims)
    )
      throw Error('OUTPUT')
    if (p.input.operation === 'daily') {
      if (
        /尚未获准施工|仅供复核/.test(original) &&
        /已批准|已获批|批准施工|正式批准|approved for/i.test(claims)
      )
        throw Error('OUTPUT')
      if (
        /no action required/i.test(original) &&
        (out.items.length || out.bullets.length || /待付款|请付款/.test(claims))
      )
        throw Error('OUTPUT')
      const numbers = (s: string) =>
        s.match(/\d+(?:[.,-]\d+)*(?:\s*%)?/g)?.map((x) => x.replaceAll(' ', '')) ?? []
      if (numbers(claims).some((v) => !numbers(original).includes(v))) throw Error('OUTPUT')
      if (/\bTTC\b/i.test(original) && /不含税|税前/.test(claims)) throw Error('OUTPUT')
    }
    for (const item of out.items)
      for (const e of item.evidence)
        if (!blocks.some((b) => b.blockId === e.blockId && b.text.includes(e.quote)))
          throw Error('EVIDENCE')
    return out
  } catch {
    throw Error('OUTPUT')
  }
}
function validateInput(p: Prepared) {
  const m = p.model
  const vector = p.input.task === 'vector'
  if (
    !p.input.blocks.length ||
    (!vector && !m.text) ||
    (vector && !m.vector) ||
    (p.input.task === 'vision' && !m.image) ||
    p.input.blocks.some(
      (b) => (b.form === 'image' && !m.image) || (b.form === 'original' && !m.files)
    ) ||
    Buffer.byteLength(JSON.stringify(p.input)) > m.maxBytes ||
    p.input.maxOutput > m.maxOutput
  )
    throw Error('UNSUPPORTED')
}
type Result = ReturnType<typeof validate>
type Work = { id: string; cancel: () => void; result: Promise<Result> }
type Entry = { priority: number; lane: string; start: () => Promise<void> }
// Only the trusted worker builds input. Adapters receive a copy of the approved data and an abort signal.
export function gateway(db: DB, resolve: (job: Job) => Prepared, invoke: Invoke, timeout = 15000) {
  const active = new Map<string, Work>()
  const queue: Entry[] = []
  const running = new Map<string, number>()
  const finish = db.prepare('UPDATE ai_jobs SET state=?,error_code=? WHERE id=?')
  const paused = new Set<string>()
  function pump() {
    queue.sort((a, b) => a.priority - b.priority)
    for (const entry of [...queue]) {
      const n = running.get(entry.lane) ?? 0
      if (n >= (entry.lane === 'cloud' ? 2 : 1)) continue
      running.set(entry.lane, n + 1)
      queue.splice(queue.indexOf(entry), 1)
      void entry.start().finally(() => {
        running.set(entry.lane, running.get(entry.lane)! - 1)
        pump()
      })
    }
  }
  function run(request: Job): Work {
    const job = structuredClone(request)
    const prepare = () => {
      const p = resolve(job)
      validateInput(p)
      return p
    }
    const p = prepare()
    const keyOf = (v: Prepared) => {
      const stable = v.contentKey
        ? { ...job, sources: job.sources.map((r) => ({ id: r.id, content: v.contentKey })) }
        : job
      return hash(['relay/v1', stable, v.model, v.input, v.stamp])
    }
    const key = keyOf(p)
    const recheck = () => {
      if (keyOf(prepare()) !== key) throw Error('STALE')
    }
    const shared = active.get(key)
    if (shared) return shared
    const id = randomUUID()
    const account = job.accountId
    const params = [account, job.task, key]
    const cacheable = !job.temporary && !job.noWrite
    const cached =
      cacheable &&
      (db
        .prepare('SELECT result_json FROM ai_results WHERE account_id=? AND kind=? AND cache_key=?')
        .pluck()
        .get(...params) as string | undefined)
    const display = (value: Result): Result =>
      p.restore
        ? JSON.parse(JSON.stringify(value), (_k, v) => (typeof v === 'string' ? p.restore!(v) : v))
        : value
    if (cached) {
      let cancelled = false
      return {
        id,
        cancel() {
          cancelled = true
        },
        result: Promise.resolve().then(() => {
          if (cancelled) throw Error('CANCELLED')
          recheck()
          return display(validate(p, JSON.parse(cached)))
        })
      }
    }
    if (
      db
        .prepare(
          "SELECT 1 FROM ai_jobs j JOIN ai_usage u ON j.id=u.job_id WHERE j.account_id=? AND j.kind=? AND j.cache_key=? AND u.state IN ('calling','unknown') LIMIT 1"
        )
        .get(...params)
    )
      throw Error('NEEDS_REVIEW')
    db.prepare(
      "INSERT INTO ai_jobs(id,account_id,kind,scope_ref,cache_key,priority,state) VALUES(?,?,?,?,?,?,'queued')"
    ).run(id, account, job.task, hash(job.sources), key, p.priority)
    const control = new AbortController()
    const { promise, resolve: done, reject } = Promise.withResolvers<Result>()
    const entry: Entry = {
      priority: p.priority,
      lane: p.model.local ? 'local' : job.task === 'vector' ? 'vector' : 'cloud',
      start: async () => {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          let receipt: Awaited<ReturnType<Invoke>>
          for (let tries = 0; ; tries++) {
            control.signal.throwIfAborted()
            recheck()
            if (paused.has(p.model.id)) throw Error('AUTH')
            const charge = reserve(db, id, job, p)
            let submitted = false
            try {
              db.prepare("UPDATE ai_jobs SET state='running',attempts=attempts+1 WHERE id=?").run(id)
              const stop = new Promise<never>((_, fail) =>
                control.signal.addEventListener('abort', () => fail(control.signal.reason), {
                  once: true
                })
              )
              timer = setTimeout(() => control.abort(Error('TIMEOUT')), timeout)
              begin(db, charge)
              submitted = true
              receipt = await Promise.race([
                invoke(p.model.id, structuredClone(p.input), control.signal),
                stop
              ])
              settle(db, charge, 'used', receipt.usage)
              break
            } catch (error) {
              settle(
                db,
                charge,
                !submitted ||
                  error instanceof NotSubmitted ||
                  (p.model.local && p.model.price?.input === 0 && p.model.price.output === 0)
                  ? 'unused'
                  : 'unknown'
              )
              if (!(error instanceof NotSubmitted)) throw error
              if (error.message === 'AUTH') {
                paused.add(p.model.id)
                throw error
              }
              clearTimeout(timer)
              if (tries >= 2 || !Number.isFinite(error.delay) || error.delay > 30000) throw error
              await wait(Math.max(50 * 2 ** tries, error.delay), undefined, {
                signal: control.signal
              }).catch(() => control.signal.throwIfAborted())
            } finally {
              clearTimeout(timer)
            }
          }
          control.signal.throwIfAborted()
          recheck()
          const value = validate(p, receipt.candidate)
          const result = display(value)
          db.transaction(() => {
            if (cacheable)
              db.prepare('INSERT OR REPLACE INTO ai_results VALUES(?,?,?,?,?,?,?)').run(
                ...params,
                JSON.stringify(job.sources),
                job.target ?? null,
                JSON.stringify(value),
                Date.now()
              )
            if (
              cacheable &&
              job.task === 'translation' &&
              job.sources.length === 1 &&
              !job.sources[0]!.part
            ) {
              const ref = job.sources[0]!
              db.prepare(
                "INSERT INTO index_changes(account_id,object_key,revision,op) VALUES(?,?,?,'upsert')"
              ).run(account, ref.id, ref.revision)
            }
            finish.run('completed', null, id)
          })()
          done(result)
        } catch (e) {
          const code =
            e instanceof Error &&
            [
              'OUTPUT',
              'STALE',
              'POLICY',
              'CANCELLED',
              'TIMEOUT',
              'BUDGET',
              'AUTH',
              'RATE',
              'UNSUPPORTED'
            ].includes(e.message)
              ? e.message
              : 'UNAVAILABLE'
          try {
            finish.run('failed', code, id)
          } finally {
            reject(Error(code))
          }
        } finally {
          clearTimeout(timer)
          active.delete(key)
        }
      }
    }
    const work = {
      id,
      result: promise,
      cancel() {
        if (active.get(key)?.id !== id) return
        control.abort(Error('CANCELLED'))
        const idx = queue.indexOf(entry)
        if (idx >= 0) {
          queue.splice(idx, 1)
          active.delete(key)
          finish.run('cancelled', 'CANCELLED', id)
          reject(Error('CANCELLED'))
        }
      }
    }
    active.set(key, work)
    queue.push(entry)
    queueMicrotask(pump)
    return work
  }
  return {
    run,
    cancelAll() {
      for (const w of active.values()) w.cancel()
    }
  }
}
