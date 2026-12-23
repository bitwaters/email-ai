import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { type Mutation, make, mutation } from '../../shared/tasks.ts'
import type { Version } from '../../shared/writing.ts'
import type { DB } from '../ai/gateway.ts'
import { policy, source, requireAllowed } from '../ai/access.ts'
import { addProof, stored, makeWork, write, view, type Work, type Overrides } from './store.ts'
import { rebuild } from './project.ts'
import { personal } from './candidates.ts'
import { dateOnly } from './time.ts'

export function createTask(db: DB, input: z.input<typeof make>) {
  const { accountId: a, title, source: ref, due } = make.parse(input),
    me = personal(db, a),
    now = Date.now()
  const auth = policy(db, a)
  requireAllowed(auth.active)
  const v = makeWork(a, randomUUID(), title, me.address, now)
  v.reason = '手动添加'
  v.manual = true
  if (due) v.timeDetails.due = dateOnly(due, me.zone)
  if (ref) {
    requireAllowed(ref.accountId === a)
    const revision = Number(
      db.prepare('SELECT revision FROM messages WHERE account_id=? AND id=?').pluck().get(a, ref.id)
    )
    const m = source(db, a, ref.id, revision, auth, true)
    v.peer = m.sender
    addProof(v, {
      source: { ...ref, revision },
      kind: 'message',
      locator: 'b1',
      quote: m.clean_text.slice(0, 160),
      at: m.received_at
    })
  }
  return db
    .transaction(() => view(write(db, v, undefined, 'user', 'create', { independent: true })))
    .immediate()
}
export function changeTask(db: DB, input: Mutation) {
  const c = mutation.parse(input)
  const a = c.todo.accountId,
    zone = personal(db, a).zone
  requireAllowed(policy(db, a).active)
  return db
    .transaction(() => {
      const active = rebuild(db, a),
        prior = stored(db, a)
      function get(ref: Version) {
        const v = active.find((i) => i.accountId === ref.accountId && i.id === ref.id)
        if (!v || v.revision !== ref.revision) throw Error('CONFLICT')
        return v
      }
      const now = Date.now()
      function save(v: Work, patch: Partial<Work>, extra: Overrides = {}) {
        const old = prior.get(v.key)
        const edit = { ...old?.edit, ...extra }
        edit.patch = { ...edit.patch, ...patch, manual: true }
        const change = {
          ...v,
          ...edit.patch,
          timeDetails: { ...v.timeDetails, ...edit.patch.timeDetails },
          updatedAt: now
        }
        if (edit.clearDue) delete change.timeDetails.due
        return write(db, change, old, 'user', c.action, edit)
      }
      const v = get(c.todo)
      const patch: Partial<Work> = { manual: true }
      switch (c.action) {
        case 'split':
        case 'merge': {
          const parents = c.action === 'merge' ? [v, get(c.other)] : [v]
          if (parents[0] === parents[1]) throw Error('INPUT')
          const proofs = parents.flatMap((p) => p.evidence)
          const parts =
            c.action === 'merge'
              ? [
                  {
                    title: (v.title + ' · ' + parents[1]!.title).slice(0, 280),
                    indices: proofs.map((_, i) => i),
                    due: undefined
                  }
                ]
              : c.parts
          const children = parts.map((part) => {
            const w = makeWork(a, randomUUID(), part.title, v.owner, now)
            w.reason = c.action === 'merge' ? '手动合并' : '手动拆分'
            w.manual = true
            for (const i of part.indices) {
              const e = proofs[i]
              if (!e) throw Error('INPUT')
              addProof(w, e)
            }
            if (part.due) w.timeDetails.due = dateOnly(part.due, zone)
            else if (c.action === 'split') {
              const origins = (prior.get(v.key)?.edit.parents ?? [])
                .map((key) => prior.get(key)?.data)
                .filter(
                  (p) =>
                    p &&
                    p.title === part.title &&
                    p.evidence.some((e) =>
                      w.evidence.some((own) => own.quote === e.quote && own.source.id === e.source.id)
                    )
                )
              if (origins.length === 1) w.timeDetails = structuredClone(origins[0]!.timeDetails)
              else if (
                v.timeDetails.due &&
                w.evidence.some((e) => e.quote.includes(v.timeDetails.due!.original)) &&
                parts.filter((x) =>
                  x.indices.some((i) => proofs[i]?.quote.includes(v.timeDetails.due!.original))
                ).length === 1
              )
                w.timeDetails.due = v.timeDetails.due
            } else if (c.action === 'merge') {
              const dates = parents.map((p) => p.timeDetails.due).filter(Boolean)
              if (dates.length && dates.every((x) => JSON.stringify(x) === JSON.stringify(dates[0])))
                w.timeDetails.due = dates[0]
              else if (dates.length) w.needsReview = true
            }
            w.risk = parents.some((p) => p.risk)
            if (c.action === 'merge') w.commitment = parents.some((p) => p.commitment)
            return write(db, w, undefined, 'user', c.action, {
              independent: true,
              parents: parents.map((p) => p.key)
            })
          })
          for (const p of parents) save(p, { hidden: true }, { children: children.map((w) => w.key) })
          return children.map(view)
        }
        case 'edit':
          patch.title = c.title
          patch.priority = c.priority
          if (c.due !== undefined) {
            patch.timeDetails = { ...prior.get(v.key)?.edit.patch?.timeDetails }
            if (c.due) patch.timeDetails.due = dateOnly(c.due, zone)
            else delete patch.timeDetails.due
          }
          break
        case 'complete':
          Object.assign(patch, {
            status: 'done',
            automatic: false,
            needsReview: false,
            reason: '手动完成'
          })
          break
        case 'restore':
          Object.assign(patch, {
            status: 'pending',
            automatic: false,
            needsReview: false,
            history: false,
            reason: '已手动恢复'
          })
          break
        case 'confirm':
          Object.assign(patch, { history: false, needsReview: false, reason: '已确认由我处理' })
          break
        case 'dismiss':
          save(v, { hidden: true }, { rejected: true })
          return []
        case 'wait':
          Object.assign(patch, {
            history: false,
            needsReview: false,
            status: 'waiting',
            owner: c.person,
            person: c.person,
            reason: '已手动转交'
          })
          break
        case 'snooze':
          patch.timeDetails = {
            ...prior.get(v.key)?.edit.patch?.timeDetails,
            snoozed: dateOnly(c.date, zone)
          }
          break
        case 'followup':
          patch.timeDetails = {
            ...prior.get(v.key)?.edit.patch?.timeDetails,
            followup: dateOnly(c.date, zone)
          }
          break
      }
      return [
        view(
          save(v, patch, c.action === 'edit' && c.due !== undefined ? { clearDue: c.due === null } : {})
        )
      ]
    })
    .immediate()
}
