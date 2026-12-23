import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { pageStore, type Page } from './pages.ts'

export type Target = { accountId: string; folderId: string }
type Batch = { items: Page['items']; generation: string }
const uid = z.int().positive().max(4294967295)
const imapToken = z.strictObject({
  protocol: z.literal('imap'),
  round: z.uuid(),
  uid: z.int().nonnegative().max(4294967295),
  modseq: z.string().regex(/^\d+$/).optional(),
  fullAt: z.int().nonnegative(),
  scanning: z.boolean(),
  resumeUid: uid.optional()
})
const graphToken = z.strictObject({
  protocol: z.literal('graph'),
  round: z.uuid(),
  next: z.string().min(1).optional(),
  delta: z.string().min(1).optional()
})
type ImapRequest = { afterUid: number; changedSince?: string; full: boolean }
export type ImapSource = {
  examine: () => Promise<{ uidValidity: string; features: string[]; highestModseq?: string }>
  list: (query: ImapRequest) => Promise<{ generation: string; uids: number[]; complete: boolean }>
  peek: (uids: number[]) => Promise<Batch>
}
export type GraphSource = (
  link: string | undefined,
  options: { idType: 'ImmutableId' }
) => Promise<{
  items: Page['items']
  expected: string[]
  nextLink?: string
  deltaLink?: string
  verifiedEmpty?: boolean
}>
export class SyncFault extends Error {
  readonly retryAfter?: number
  constructor(
    code:
      | 'TOKEN_EXPIRED'
      | 'NO_CONDSTORE'
      | 'PROXY'
      | 'AUTH'
      | 'NETWORK'
      | 'THROTTLED'
      | 'INCOMPLETE'
      | 'SUSPENDED',
    retryAfter?: number
  ) {
    super(code)
    this.retryAfter = retryAfter
  }
}
const fault = (e: unknown, code: string) => e instanceof SyncFault && e.message === code
const key = (t: Target) => JSON.stringify([t.accountId, t.folderId])
export function pollInterval(purpose: string) {
  return (purpose === 'inbox' || purpose === 'sent' ? 3 : purpose === 'drafts' ? 7 : 15) * 60000
}

export function synchronizer(db: Database.Database, prior?: import('./identity.ts').MoveProof) {
  const pages = pageStore(db, prior)
  const busy = new Set<string>()
  const allowed = db
    .prepare(
      `SELECT a.protocol FROM accounts a JOIN folders f ON a.id=f.account_id
 WHERE a.id=? AND f.id=? AND a.disconnected=0`
    )
    .pluck()
  const deactivateMatches = db.prepare(`UPDATE message_locations AS old SET active=0
 WHERE old.account_id=? AND old.folder_id=? AND old.generation<>? AND old.active=1
 AND EXISTS(SELECT 1 FROM current_locations n WHERE n.account_id=old.account_id
 AND n.folder_id=old.folder_id AND n.message_id=old.message_id)`)
  async function exclusive<T>(target: Target, protocol: string, fn: () => Promise<T>) {
    const id = key(target)
    if (busy.has(id)) throw Error('BUSY')
    if (allowed.get(target.accountId, target.folderId) !== protocol) throw Error('POLICY')
    busy.add(id)
    try {
      return await fn()
    } finally {
      busy.delete(id)
    }
  }
  function finish(t: Target) {
    const result = pages.status(t.accountId, t.folderId)!
    if (result.complete) deactivateMatches.run(t.accountId, t.folderId, result.generation)
    return result
  }
  function imap(
    t: Target,
    source: ImapSource,
    options: {
      full?: boolean
      now?: number
      signal?: AbortSignal
      recent?: ReadonlySet<number>
      progress?: (remaining: number, recentLeft: number, failed: number) => Promise<void>
      arrivals?: (highest: number) => number[]
    } = {}
  ) {
    return exclusive(t, 'imap_smtp', async () => {
      const check = () => {
        if (options.signal?.aborted) throw new SyncFault('SUSPENDED')
      }
      const now = options.now ?? Date.now()
      const before = pages.status(t.accountId, t.folderId)
      const info = await source.examine()
      check()
      const generation = info.uidValidity
      if (!/^[1-9]\d{0,9}$/.test(generation) || !uid.safeParse(+generation).success)
        throw Error('GENERATION')
      const scope = { ...t, generation }
      let after = pages.begin(scope, before?.generation)
      const last = after ? imapToken.parse(JSON.parse(after)) : undefined
      const full =
        !!options.full || !last || !!last.scanning || !!before?.failed || now - last.fullAt >= 86400000
      const high = last?.uid ?? 0
      const resume = last?.scanning && !before?.failed && !options.full ? last.resumeUid : undefined
      const request: ImapRequest = { full, afterUid: full ? (resume ?? 0) : high }
      const condstore = info.features.includes('CONDSTORE') || info.features.includes('QRESYNC')
      if (!full && condstore && last?.modseq) request.changedSince = last.modseq
      let inventory
      try {
        inventory = await source.list(request)
      } catch (e) {
        if (!request.changedSince || !fault(e, 'NO_CONDSTORE')) throw e
        // The extension is optional. Re-read all flags before resuming plain UID polling.
        delete request.changedSince
        request.full = true
        request.afterUid = 0
        inventory = await source.list(request)
      }
      check()
      if (inventory.generation !== generation || !inventory.complete) throw new SyncFault('INCOMPLETE')
      const ids = z
        .array(uid)
        .parse(inventory.uids)
        .sort((a, b) => a - b)
      if (ids.length !== new Set(ids).size) throw new SyncFault('INCOMPLETE')
      const round = randomUUID()
      // Resume an interrupted full scan at the last committed UID. A changed
      // generation discards this cursor. Incremental changes can be replayed.
      let max = high
      const recent = options.recent ? ids.filter((id) => options.recent!.has(id)).reverse() : []
      const history = options.recent ? ids.filter((id) => !options.recent!.has(id)) : ids
      const batches: number[][] = []
      for (const group of [recent, history])
        for (let i = 0; i < group.length; i += 250) batches.push(group.slice(i, i + 250))
      if (!batches.length) batches.push([])
      let highest = ids.at(-1) ?? 0
      let remaining = ids.length
      let recentLeft = recent.length
      for (const [i, batch] of batches.entries()) {
        check()
        // Interleave one bounded group of new arrivals before each history page.
        // Always leave the original history page in place and advance it once.
        if (options.arrivals && !recentLeft && batch.length) {
          const arrivals = z.array(uid).max(250).parse(options.arrivals(highest))
          if (arrivals.length) {
            if (arrivals.some((id) => id <= highest) || new Set(arrivals).size !== arrivals.length)
              throw new SyncFault('INCOMPLETE')
            const priority = await source.peek(arrivals)
            check()
            if (priority.generation !== generation) throw new SyncFault('INCOMPLETE')
            highest = Math.max(...arrivals)
            max = Math.max(max, highest)
            const token = JSON.stringify(
              imapToken.parse({
                protocol: 'imap',
                round,
                uid: max,
                scanning: true,
                fullAt: last?.fullAt ?? 0
              })
            )
            const page = pages.commit({
              ...scope,
              after,
              next: token,
              final: false,
              expected: arrivals.map(String),
              items: priority.items
            })
            after = token
            await options.progress?.(remaining, 0, page.failed)
            await setImmediate()
            check()
          }
        }
        const result = batch.length ? await source.peek(batch) : { items: [], generation }
        check()
        if (result.generation !== generation) throw new SyncFault('INCOMPLETE')
        const final = i + 1 === batches.length
        max = Math.max(max, ...batch)
        const next = JSON.stringify(
          imapToken.parse({
            protocol: 'imap',
            round,
            uid: max,
            scanning: !final,
            resumeUid:
              !final && request.full && !options.recent?.has(batch[0]!) ? batch.at(-1) : undefined,
            fullAt: request.full && final ? now : (last?.fullAt ?? 0),
            modseq: condstore && final ? info.highestModseq : last?.modseq
          })
        )
        const committed = pages.commit({
          ...scope,
          after,
          next,
          final,
          expected: batch.map(String),
          items: result.items,
          verifiedEmpty: ids.length === 0
        })
        after = next
        remaining -= batch.length
        recentLeft = Math.max(0, recentLeft - batch.length)
        await options.progress?.(remaining, recentLeft, committed.failed)
        await setImmediate()
      }
      return finish(t)
    })
  }
  function graph(t: Target, source: GraphSource, signal?: AbortSignal) {
    return exclusive(t, 'graph', async () => {
      const old = pages.status(t.accountId, t.folderId)
      let generation = old?.generation ?? randomUUID()
      let after = pages.begin({ ...t, generation }, old?.generation)
      let cursor = after ? graphToken.parse(JSON.parse(after)) : undefined
      const visited = new Set<string>()
      let reset = false
      for (let n = 0; n < 10000; n++) {
        if (signal?.aborted) throw new SyncFault('SUSPENDED')
        const link = cursor?.next ?? cursor?.delta
        if (link && visited.has(link)) throw new SyncFault('INCOMPLETE')
        if (link) visited.add(link)
        let page
        try {
          page = await source(link, { idType: 'ImmutableId' })
        } catch (e) {
          if (!link || reset || !fault(e, 'TOKEN_EXPIRED')) throw e
          const previous = generation
          generation = randomUUID()
          after = pages.begin({ ...t, generation }, previous)
          cursor = undefined
          reset = true
          visited.clear()
          continue
        }
        if (signal?.aborted) throw new SyncFault('SUSPENDED')
        if (!!page.nextLink === !!page.deltaLink) throw new SyncFault('INCOMPLETE')
        const final = !!page.deltaLink
        if (!final && visited.has(page.nextLink!)) throw new SyncFault('INCOMPLETE')
        cursor = graphToken.parse({
          protocol: 'graph',
          round: randomUUID(),
          next: page.nextLink,
          delta: page.deltaLink ?? cursor?.delta
        })
        const next = JSON.stringify(cursor)
        pages.commit({
          ...t,
          generation,
          after,
          next,
          final,
          expected: page.expected,
          items: page.items,
          verifiedEmpty: page.verifiedEmpty
        })
        if (final) return finish(t)
        after = next
        await setImmediate()
      }
      throw new SyncFault('INCOMPLETE')
    })
  }
  return { imap, graph, status: pages.status }
}

// Schedule from completion, so an overlong read can never overlap its successor.
// The caller handles recovery policy. A failed or paused account stops here.
export function pollMailbox(
  purpose: string,
  run: (signal: AbortSignal) => Promise<unknown>,
  onError: (error: unknown) => void
) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  async function tick() {
    try {
      await run(controller.signal)
      if (!controller.signal.aborted) timer = setTimeout(tick, pollInterval(purpose))
    } catch (error) {
      if (!controller.signal.aborted) onError(error)
    }
  }
  void tick()
  return () => {
    controller.abort()
    clearTimeout(timer)
  }
}
