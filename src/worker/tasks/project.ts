import { type DB, hash } from '../ai/gateway.ts'
import { source, policy } from '../ai/access.ts'
import { personal, assigned, signature, type Candidate, type Letter } from './candidates.ts'
import { addProof, makeWork, proof, stored, write, type Work, type Stored } from './store.ts'
import { follow, replied } from './follow.ts'
import { inquiry, response } from './waiting.ts'
import { resolveSent, engineering } from './resolve.ts'
import { verified, promise } from './sent.ts'
import { parseTime } from './time.ts'

export type Me = ReturnType<typeof personal>
type Input = Letter & { content_hash: string; candidates_json: string }
export type ActionMap = Map<string, Work>
function incoming(all: ActionMap, m: Input, me: Me) {
  const items: Candidate[] = JSON.parse(m.candidates_json)
  for (const c of items) {
    const who = assigned(m, me, c)
    if (!who) continue
    const quote = c.evidence[0]!.quote
    const code = c.action
    const key = hash([m.thread_id, m.sender, code, me.address])
    const prev = all.get(key)
    const v =
      prev ?? makeWork(m.account_id, key, code, me.address, m.received_at, code, m.thread_id, m.sender)
    if (!prev || !who.history) {
      v.history = who.history
      v.needsReview = who.history || who.review
      v.status = 'pending'
      v.automatic = false
      v.reason = who.history
        ? '历史回填，请先核对已有答复'
        : who.review
          ? '责任人待确认'
          : '来信明确指派'
    }
    if (/到账|审批|验收|整改|实际付款/.test(code)) v.risk = true
    if (/紧急|urgent/i.test(quote)) v.priority = 'urgent'
    v.header = m.message_id_header
    const field = /发货安排|色卡寄送/.test(code) ? 'shipment' : 'due'
    const zone = JSON.parse(m.policy_json).zone as string | undefined
    const when = parseTime(
      c.timeText ?? quote,
      m.sent_at ?? m.received_at,
      zone ?? (/\d+\s*月/.test(quote) ? me.zone : undefined)
    )
    if (when) {
      const last = v.timeDetails[field]
      if (last && last.original !== when.original) v.change = last.original + ' → ' + when.original
      v.timeDetails[field] = when
      if (when.precision === 'ambiguous' && field === 'due' && !who.history) {
        v.needsReview = true
        v.reason = '时间或时区不明确，请确认'
      }
    }
    addProof(v, proof(m, quote))
    all.set(key, v)
  }
}
function validInputs(db: DB, a: string) {
  const auth = policy(db, a)
  if (
    !auth.active ||
    [...auth.global, ...auth.config.restrictions].some(
      (r) => r.kind === 'purpose' && r.id === 'analysis' && r.level === 'deny'
    )
  )
    return []
  const messages = db
    .prepare(
      'SELECT m.*,i.content_hash,i.candidates_json FROM todo_inputs i JOIN messages m ON m.account_id=i.account_id AND m.id=i.message_id WHERE i.account_id=? ORDER BY received_at,m.id'
    )
    .all(a) as Input[]
  return messages.filter((m) => {
    try {
      source(db, a, m.id, m.revision, auth, true)
      return signature(m) === m.content_hash
    } catch {
      return false
    }
  })
}
export function rebuild(db: DB, a: string) {
  return db
    .transaction(() => {
      const me = personal(db, a),
        all: ActionMap = new Map()
      const previous = stored(db, a)
      const auth = policy(db, a)
      const deny = [...auth.global, ...auth.config.restrictions].some(
        (r) =>
          r.level === 'deny' &&
          ((r.kind === 'account' && r.id === a) || (r.kind === 'purpose' && r.id === 'analysis'))
      )
      const analyze = !deny && auth.config.enabled && auth.config.analysis && auth.config.automatic
      const recorded = new Set(
        [...previous.values()].flatMap((v) =>
          v.data.evidence.filter((e) => e.kind === 'sent').map((e) => JSON.stringify(e))
        )
      )
      const events = [
        ...validInputs(db, a).map((m) => ({ at: m.received_at, m })),
        ...verified(db, a, me).map((s) => ({ at: s.at, s }))
      ].sort((l, r) => l.at - r.at)
      for (const event of events) {
        if ('m' in event) {
          incoming(all, event.m, me)
          engineering(all, event.m)
          response(all, event.m, me)
          replied(all, event.m)
        } else if (analyze || (!deny && recorded.has(JSON.stringify(event.s.e)))) {
          promise(all, event.s, me)
          resolveSent(all, event.s, me)
          follow(all, event.s, me, inquiry(all, event.s, me))
        } else if (event.s.follow && event.s.e.locator.startsWith('outbox:')) follow(all, event.s, me)
      }
      // Sent may arrive before its original request. Keep the existing task ID and its user edits.
      for (const [key, item] of all) {
        if (previous.has(key) || !item.person) continue
        const sent = item.evidence.find((p) => p.kind === 'sent')
        if (!sent) continue
        const prior = [...previous.values()].find(
          ({ data: v }) =>
            v.code === item.code &&
            v.peer === item.peer &&
            !all.has(v.key) &&
            v.evidence.some(
              (p) => p.kind === 'sent' && p.source.id === sent.source.id && p.locator === sent.locator
            )
        )
        if (prior) {
          all.delete(key)
          item.key = prior.data.key
          item.id = prior.data.id
          all.set(item.key, item)
        }
      }
      overlay(all, previous, db, a)
      for (const [key, v] of all) write(db, v, previous.get(key), 'system', v.reason)
      return [...all.values()].filter((v) => !v.hidden)
    })
    .immediate()
}
function overlay(all: ActionMap, previous: Map<string, Stored>, db: DB, a: string) {
  const auth = policy(db, a)
  for (const [key, { data, edit }] of previous) {
    const current = all.get(key)
    if (!current) {
      if (edit.independent) all.set(key, structuredClone(data))
      else if (edit.patch)
        all.set(key, { ...data, evidence: [], reason: '原始依据不可用，请人工核对', needsReview: true })
      else
        all.set(key, {
          ...data,
          hidden: true,
          evidence: [],
          automatic: false,
          status: 'pending',
          commitment: false,
          reason: '原始依据不可用'
        })
    }
    const work = all.get(key)!
    if (edit.patch) {
      const changed = { ...work.timeDetails, ...edit.patch.timeDetails }
      Object.assign(work, edit.patch)
      work.timeDetails = changed
      if (edit.clearDue) delete work.timeDetails.due
      work.updatedAt = Math.max(work.updatedAt, data.updatedAt)
    }
    if (edit.independent || edit.patch) {
      // Recheck the original set. A merged item may lose a restricted source between two renders.
      const refs: Work['evidence'] = edit.independent
        ? JSON.parse(
            String(
              db
                .prepare(
                  'SELECT evidence_json FROM todo_events WHERE account_id=? AND todo_id=? AND revision=1'
                )
                .pluck()
                .get(a, work.id)
            )
          )
        : work.evidence
      const missing = !current && !edit.independent
      work.evidence = refs.filter((e) => {
        if (e.kind === 'user' || e.locator.startsWith('outbox:')) return true
        try {
          const m = source(db, a, e.source.id, e.source.revision, auth, true)
          return e.kind === 'attachment' || m.clean_text.includes(e.quote)
        } catch {
          return false
        }
      })
      if (missing || work.evidence.length !== refs.length) {
        work.reason = '原始依据不可用，请人工核对'
        work.needsReview = true
        delete work.change
      }
    }
    if (edit.children || edit.rejected) work.hidden = true
  }
}
