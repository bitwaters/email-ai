import type { DB } from '../ai/gateway.ts'
import { hash } from '../ai/gateway.ts'
import { source, policy } from '../ai/access.ts'
import { row, frozen } from '../writing/outbox.ts'
import { visible } from '../writing/mime.ts'
import { type Letter, presentText } from './candidates.ts'
import { type Proof } from '../../shared/tasks.ts'
import { addProof, makeWork, proof, type Work } from './store.ts'
import type { ActionMap, Me } from './project.ts'
import { parseTime } from './time.ts'

export type Sent = {
  recipient: string
  body: string
  key: string
  at: number
  e: Proof
  reply?: string
  thread?: string
  files: { id: string; name: string }[]
  bounced: boolean
  follow?: number
}
export function verified(db: DB, a: string, me: Me): Sent[] {
  const events: Sent[] = []
  const auth = policy(db, a)
  if (!auth.active) return events
  const local = db
    .prepare(
      `SELECT o.id,r.address,r.result,r.evidence_json FROM outbox o JOIN outbox_recipients r ON r.account_id=o.account_id AND r.send_id=o.id
 WHERE o.account_id=? AND o.state IN ('accepted','partial','failed','unknown') AND r.result IN ('accepted','bounced')`
    )
    .all(a) as { id: string; address: string; result: string; evidence_json: string }[]
  for (const accepted of local) {
    const r = row(db, { accountId: a, id: accepted.id }),
      { content: p, choice } = frozen(r)
    const evidence = JSON.parse(accepted.evidence_json ?? '{}')
    if (
      !me.own.has(p.envelope.identityId.toLowerCase()) ||
      (!evidence.later && (evidence.channel !== 'smtp' || evidence.result !== 'accepted'))
    )
      continue
    const recipient = accepted.address.toLowerCase()
    if (me.own.has(recipient)) continue
    const body = presentText(visible({ ...p, quote: '', signature: '', files: [] }).text)
    const at = evidence.at ?? r.created_at
    const e: Proof = {
      kind: 'sent',
      source: { accountId: a, id: r.id, revision: evidence.attempt ?? 1 },
      at,
      locator: 'outbox:' + recipient,
      quote: body.slice(0, 500)
    }
    events.push({
      key: r.message_id_header,
      at,
      recipient,
      body,
      e,
      reply: p.inReplyTo,
      files: p.files.filter((x) => !x.inline && x.bytes > 0),
      bounced: accepted.result === 'bounced',
      follow: choice.followupAt
    })
  }
  // A provider copy of a local submission can never promote unverified recipients.
  const mobile = db
    .prepare(
      `SELECT m.* FROM messages m WHERE m.account_id=? AND EXISTS(
 SELECT 1 FROM message_locations l JOIN folders f ON f.account_id=l.account_id AND f.id=l.folder_id
 WHERE l.account_id=m.account_id AND l.message_id=m.id AND l.active=1 AND f.purpose='sent')
 AND NOT EXISTS(SELECT 1 FROM outbox o WHERE o.account_id=m.account_id AND (o.message_id_header=m.message_id_header OR o.sent_message_id=m.id))`
    )
    .all(a) as Letter[]
  for (const m of mobile) {
    if (
      m.sent_at < me.baseline ||
      !me.own.has(m.sender.toLowerCase()) ||
      !m.message_id_header ||
      !m.sent_at
    )
      continue
    try {
      source(db, a, m.id, m.revision, auth, true)
    } catch {
      continue
    }
    const { to, cc = [] } = JSON.parse(m.recipients_json)
    const body = presentText(m.clean_text)
    if (!body || /自动回复|out of office/i.test(m.subject + ' ' + body)) continue
    const files = db
      .prepare(
        "SELECT id,filename AS name FROM attachments WHERE account_id=? AND message_id=? AND kind='attachment' AND size_bytes>0 AND state NOT IN ('deleted','blocked','quarantine','missing')"
      )
      .all(a, m.id) as Sent['files']
    for (const recipient of new Set<string>([...to, ...cc].map((s) => s.toLowerCase()))) {
      if (me.own.has(recipient)) continue
      events.push({
        key: m.message_id_header,
        at: m.sent_at,
        recipient,
        body,
        e: proof(m, body, 'sent', 'sent:' + recipient),
        files,
        thread: m.thread_id,
        bounced: false,
        reply: JSON.parse(m.headers_json).inReplyTo
      })
    }
  }
  return events
}
export function matchWork(all: ActionMap, s: Sent, pattern: RegExp) {
  const list = [...all.values()].filter(
    (v) =>
      v.peer === s.recipient &&
      pattern.test(v.code) &&
      v.status !== 'done' &&
      (!s.thread || !s.reply || v.thread === s.thread) &&
      (!s.reply || v.header === s.reply || v.thread === s.thread)
  )
  return list.length === 1 ? list[0] : undefined
}
export function promise(all: ActionMap, s: Sent, me: Me) {
  const { body, recipient, e, at } = s
  if (
    /^(?:>|转发)|(?:自动回复|休假中|out of office|I will not|I won't|I cannot|I can't)|(?:无法|不能|不再|不会|可能|如果|预计|请你|请您|能否|待确认|尚未|尚不)/i.test(
      body
    )
  )
    return
  const invoice = /(?:明天|后天|周[一二三四五六日]前?|我会|将).{0,10}(?:发|提供|交).{0,6}修正版/.test(
    body
  )
  const review = /(?:周[一二三四五六日]前?|明天|我会|将).{0,10}反馈复核意见/.test(body)
  const generic = body.match(/(?:我会|我将|我们会|I will)\s*[^。！\n?？]{1,100}/i)?.[0]
  if (!invoice && !review && !generic) return
  const code = invoice ? '提供修正版发票' : review ? '反馈复核意见' : generic!
  const key = hash([s.key, recipient, code])
  const item =
    (invoice || review ? matchWork(all, s, new RegExp(code)) : undefined) ??
    makeWork(e.source.accountId, key, code, me.address, at, code, s.thread, recipient)
  item.person = recipient
  item.needsReview = s.bounced || item.timeDetails.due?.precision === 'ambiguous'
  item.history = false
  item.commitment = !s.bounced
  item.reason = s.bounced ? '收件人退信，承诺需重新核对' : '本人已发，按收件人核实'
  const when = parseTime(
    body.split(/[，,。]/).find((v) => /修正版|反馈复核意见|我会|我将|I will/i.test(v)) ?? body,
    at,
    me.zone
  )
  if (when) item.timeDetails.promised = when
  if (when?.precision === 'ambiguous') item.needsReview = true
  addProof(item, e)
  all.set(item.key, item)
}
