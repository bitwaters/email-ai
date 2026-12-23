import { randomUUID } from 'node:crypto'
import { hash, type DB } from '../ai/gateway.ts'
import { source, policy, requireAllowed } from '../ai/access.ts'
import { presentText } from '../tasks/candidates.ts'
import type { Operation } from '../../shared/accounts.ts'
import type { Report } from '../../shared/search.ts'
import type { localSearch } from '../storage/local-search.ts'

type Input = Extract<Operation, { kind: 'search:preview' }>['input']
type Ref = Input['sources'][number]
const key = (r: Ref) => r.accountId + ':' + r.id
export function timeline(core: DB, local: ReturnType<typeof localSearch>) {
  const detail = core.prepare(`SELECT m.thread_id,m.sent_at,m.recipients_json,a.address,
 EXISTS(SELECT 1 FROM message_locations l JOIN folders f ON f.account_id=l.account_id AND f.id=l.folder_id WHERE l.account_id=m.account_id AND l.message_id=m.id AND l.active=1 AND f.purpose='sent') sent
 FROM messages m JOIN accounts a ON a.id=m.account_id WHERE m.account_id=? AND m.id=?`)
  function read(r: Ref) {
    const a = r.accountId,
      auth = policy(core, a),
      c = auth.config
    requireAllowed(auth.active && c.enabled && c.analysis && c.providers.includes(c.model))
    requireAllowed(
      ![...auth.global, ...c.restrictions].some(
        (b) =>
          b.level === 'deny' &&
          ((b.kind === 'purpose' && ['analysis', 'timeline'].includes(b.id)) ||
            (b.kind === 'service' && b.id === c.model))
      )
    )
    const m = source(core, a, r.id, r.revision, auth, true)
    const info = local.data(a, r.id)
    requireAllowed(info)
    const meta = detail.get(a, r.id) as {
      thread_id: string | null
      sent_at: number | null
      recipients_json: string
      address: string
      sent: number
    }
    const body = presentText(m.clean_text)
    const sent = !!meta.sent && m.sender.toLowerCase() === meta.address.toLowerCase()
    const people = [m.sender, ...JSON.parse(meta.recipients_json).to] as string[]
    const tokens = [
      ...new Set(
        (m.subject + ' ' + body + ' ' + info.fields.filenames).match(
          /\b(?:[A-Z]+\d+|[\w]+(?:-[\w]+)+|\d{5,})\b/gi
        ) ?? []
      )
    ]
    return {
      source: info.source,
      thread: meta.thread_id,
      body,
      sent,
      people,
      tokens,
      at: sent ? (meta.sent_at ?? m.received_at) : m.received_at,
      verified: JSON.parse(m.policy_json).verifiedApprover === true
    }
  }
  type Mail = ReturnType<typeof read>
  const plans = new Map<
    string,
    { until: number; refs: { ref: Ref; stamp: string }[]; incomplete: boolean }
  >()
  function preview(q: Input) {
    const accounts = [...new Set(q.accountIds)]
    requireAllowed(q.sources.every((r) => accounts.includes(r.accountId)))
    const unique = new Map<string, Mail>()
    let omitted = 0,
      truncated = false
    for (const r of q.sources) {
      try {
        unique.set(key(r), read(r))
      } catch {
        omitted++
      }
    }
    const seed = [...unique.values()]
    if (q.scope === 'related' && seed.length) {
      for (const a of accounts) {
        const rows = core
          .prepare(
            `SELECT id,revision FROM messages WHERE account_id=? AND content_state='complete' ORDER BY received_at DESC LIMIT 501`
          )
          .all(a) as Ref[]
        if (rows.length > 500) truncated = true
        for (const r of rows.slice(0, 500)) {
          const ref = { ...r, accountId: a }
          if (unique.has(key(ref))) continue
          if (unique.size >= 200) {
            truncated = true
            break
          }
          try {
            const x = read(ref)
            const matches = seed.some((y) => {
              if (x.thread && x.thread === y.thread && x.source.accountId === y.source.accountId)
                return true
              const shared = x.tokens.filter((t) => y.tokens.includes(t))
              const peer = x.people.some(
                (p) => y.people.includes(p) && p !== (y.sent ? y.people[0] : y.people[1])
              )
              return shared.some((k) => !/^R\d+$/i.test(k)) || (shared.length > 0 && peer)
            })
            if (matches) unique.set(key(ref), x)
          } catch {
            /* Never disclose inaccessible related candidates. */
          }
        }
      }
    }
    const planId = randomUUID()
    const refs = [...unique.values()].map((m) => ({
      ref: { accountId: m.source.accountId, id: m.source.id, revision: m.source.revision },
      stamp: hash(m)
    }))
    plans.clear()
    plans.set(planId, { until: Date.now() + 300000, refs, incomplete: truncated || omitted > 0 })
    return { planId, messages: refs.length, omitted, truncated, accounts: accounts.length, micro: 0 }
  }
  function build(planId: string): Report {
    const p = plans.get(planId)
    plans.delete(planId)
    requireAllowed(p && p.until >= Date.now())
    const letters: Mail[] = []
    let changed = p.incomplete
    for (const r of p.refs) {
      try {
        const m = read(r.ref)
        if (hash(m) === r.stamp) letters.push(m)
        else changed = true
      } catch {
        changed = true
      }
    }
    const report: Report = { events: [], people: [], conclusions: [], open: [], external: false }
    const decisions = new Map<string, { text: string; citation: number }>()
    const people = new Set<string>()
    const drawings = new Set<string>()
    const approved = new Set<string>()
    events: for (const m of letters.sort((x, y) => x.at - y.at)) {
      m.people.forEach((w) => people.add(w))
      const body = m.body,
        context = m.source.subject + ' ' + body
      const subject = context.match(/\b(?!R\d+\b)(?:[A-Z]+-)*[A-Z]+\d+\b/)?.[0]
      const drawing = subject && /R\d+/i.test(context) && /图纸|施工|复核|请查收|批准/.test(context)
      if (drawing) drawings.add(subject)
      const sentences = body.split(/(?<=[。！？\n])/).filter((s) => s.trim())
      for (const sentence of sentences.length ? sentences : [body]) {
        if (report.events.length >= 500) {
          report.open.push('较长往来仅展示前 500 段，请缩小范围核实最新状态')
          decisions.clear()
          break events
        }
        const quote = sentence.trim().slice(0, 700)
        if (!quote || /^(?:亲爱的.*|.*你好|您好|谢谢|此致|敬礼)[，,！!。 ]*$/.test(quote)) continue
        const citation = report.events.length
        const entry = {
          source: m.source,
          quote,
          event: m.sent ? '我已发出' : '收到邮件',
          at: m.at,
          locator: '正文 · v' + m.source.revision
        }
        const decision = (label: string, text: string) => {
          entry.event = label
          const key = (drawing ? subject : '') + ' · ' + label
          const prior = decisions.get(key)
          if (prior && prior.text !== text && ['施工指示', '正式批准'].includes(label)) {
            decisions.set(key + prior.citation, {
              ...prior,
              text: prior.text.replace('现行指示', '此前指示').replace('正式批准', '此前批准')
            })
            report.open.push(subject + ' 的' + label + '有变化，请核对两份原件')
          }
          decisions.set(key, { text, citation })
        }
        if (
          m.sent &&
          /(周[一二三四五六日]|将|承诺|之前|明天).*(反馈|提交)/.test(quote) &&
          !/自动回复|尚未|不能|无法/.test(quote)
        )
          decision('我的承诺', '我的承诺 · ' + quote)
        if (!drawing && !m.sent) {
          if (/改为|推迟至|提前至|调整为|变更为|rescheduled to|postponed until/i.test(quote))
            decision('安排变化', '安排变化 · ' + quote)
          else if (
            /请.{0,18}(确认|提供|提交)|please (confirm|provide|submit)|pouvez-vous confirmer/i.test(
              quote
            )
          )
            decision('对方请求', '对方请求 · ' + quote)
        }
        if (drawing) {
          const received = quote.match(/(R\d+)(?:\s*版)?(?:图纸)?(?:已整理好|[，, ]*请查收|仅供复核)/i)
          if (received && !m.sent && !/未收到|尚未收到|此前|旧版/.test(quote))
            decision('最新收到', '最新收到 ' + received[1])
          const instruction = quote.match(/(?:继续|请|现场)按\s*(R\d+)\s*施工/)
          if (instruction && !/不得|禁止|不能|取消|撤销|停止|待确认|[?？]/.test(quote))
            decision('施工指示', '现行指示 · 按 ' + instruction[1] + ' 施工')
          if (/仅供复核|未获准/.test(quote) && /R\d+/.test(quote)) decision('版本限制', quote)
          const approval = quote.match(
            /^(?:本人|现)?(?:明确批准|正式批准)\s*(?:按)?\s*((?:[A-Z]+-)*[A-Z]+\d+)\s*(?:的)?\s*(R\d+)\s*(?:图纸)?施工[。.!！]?$/
          )
          if (
            m.verified &&
            !m.sent &&
            approval &&
            approval[1] === subject &&
            !/尚未|没有|未批准|待确认|不得|如果|若|撤销|禁止|作废|无效|[?？]|请.*批准/.test(quote)
          ) {
            decision('正式批准', '正式批准 · ' + subject + ' ' + approval[2] + ' 施工')
            approved.add(subject)
          }
          if (m.verified && /撤销|作废/.test(quote) && /批准/.test(quote)) {
            for (const k of decisions.keys())
              if (k.startsWith(subject + ' · 正式批准')) decisions.delete(k)
            approved.delete(subject)
          }
        }
        if (/已提交|已执行|已完工/.test(quote)) entry.event = '进度说明 · 待核实'
        report.events.push(entry)
      }
    }
    report.people = [...people]
    report.conclusions = [...decisions.values()]
    if (changed) report.open.push('部分来源未覆盖或已失效，请核对原件')
    if (!report.events.length) report.open.push('证据不足')
    for (const id of drawings)
      if (!approved.has(id)) report.open.push(id + ' 正式批准证据不足，施工指示不能证明已获批')
    if (drawings.size) report.open.push('提交、执行与验收情况需另行核实')
    if (!report.conclusions.length && report.events.length)
      report.open.push('未找到可确认的决定，请核对原文')
    return report
  }
  return { preview, build }
}
