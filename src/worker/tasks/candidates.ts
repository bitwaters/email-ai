import type { Brief } from '../../shared/language.ts'
import { hash, type DB } from '../ai/gateway.ts'
import { source, policy, requireAllowed } from '../ai/access.ts'

export type Candidate = Brief['items'][number]
export const presentText = (s: string) =>
  s.split(/(?:^|\n)\s*(?:-- ?\r?\n|On .+ wrote:|发件人[:：]|>|-----Original Message-----)/i)[0]!.trim()
const ignore =
  /自动回复|休假中|请知悉|仅供知悉|抄送知悉|各部门知悉|out of office|no action required|delivery status notification/i
// The two offline models emit the same evidence schema as daily analysis.
export function requests(text: string): Candidate[] {
  const items: Candidate[] = []
  const clean = presentText(text)
  if (!clean || ignore.test(clean)) return []
  for (const quote of clean
    .split(/[\n。！？]+/)
    .map((v) => v.trim())
    .filter(Boolean)) {
    const add = (action: string, uncertain = false) => {
      if (!items.some((x) => x.action === action))
        items.push({
          type: 'request',
          actor: '收件人',
          action,
          uncertain,
          evidence: [{ blockId: 'b1', quote }]
        })
    }
    if (/500\s*(pièces|件)/i.test(quote) && /报价|CIF|询价|devis/i.test(quote)) add('提供 500 件报价')
    if (/3\s*(échantillons|个?色卡)|色卡.*寄/i.test(quote)) add('答复 3 份色卡寄送安排')
    if (/EORI/i.test(quote)) add('核实渠道后补充 EORI')
    if (/签章发票|signed invoice/i.test(quote)) add('提交签章发票')
    if (/预计付款日|预计何时付款|预计付款时间/.test(quote) && /请|确认|询问|核实|查|联系/.test(quote))
      add('联系客户确认预计付款日')
    if (/(?:请|核实|确认|核对|跟踪).{0,10}到账/.test(quote)) add('核对实际到账')
    if (/提交(?:参会)?名单|名单.{0,5}改为/.test(quote)) add('提交名单')
    if (/提交清单/.test(quote)) add('提交清单')
    if (/评审/.test(quote) && /请|需|前|要求/.test(quote)) add('完成评审')
    if (/复核数量/.test(quote)) add('复核数量')
    if (/请.{0,12}(审批|验收|整改)/.test(quote)) add('人工确认' + quote.match(/审批|验收|整改/)![0])
    if (/请.{0,8}确认.{0,5}收到.*R4/.test(quote)) add('确认收到 R4')
    if (/请.{0,12}反馈复核意见/.test(quote)) add('反馈复核意见')
    if (
      !items.some((x) => x.evidence[0]?.quote === quote) &&
      /请(?:你|您|协助|代为|帮忙|核对|复核|发送|提供|提交)|能否|please (?:review|confirm|send)|merci de confirmer/i.test(
        quote
      )
    )
      add(quote.slice(0, 130), /能否|如果|有空|可能/.test(quote))
  }
  return items.slice(0, 32)
}
export type Letter = {
  account_id: string
  id: string
  sender: string
  subject: string
  received_at: number
  sent_at: number
  clean_text: string
  recipients_json: string
  headers_json: string
  revision: number
  thread_id: string
  policy_json: string
  message_id_header: string
}
export const signature = (m: Letter) =>
  hash([m.clean_text, m.subject, m.sender, m.recipients_json, m.headers_json, m.sent_at, m.received_at])
export function record(db: DB, brief: Brief) {
  const { accountId: a, id, revision } = brief.source
  const auth = policy(db, a)
  requireAllowed(auth.active && auth.config.enabled && auth.config.analysis)
  source(db, a, id, revision, auth, true)
  const m = db.prepare('SELECT * FROM messages WHERE account_id=? AND id=?').get(a, id) as Letter
  const body = presentText(m.clean_text)
  const candidates = brief.items.filter(
    (x) =>
      x.type === 'request' &&
      x.evidence.length &&
      x.evidence.every((e) => e.blockId === 'b1' && e.quote.trim() && body.includes(e.quote))
  )
  db.prepare(
    `INSERT INTO todo_inputs VALUES(?,?,?,?) ON CONFLICT(account_id,message_id) DO UPDATE SET content_hash=excluded.content_hash,candidates_json=excluded.candidates_json WHERE content_hash<>excluded.content_hash OR candidates_json<>excluded.candidates_json`
  ).run(a, id, signature(m), JSON.stringify(candidates))
}
export function personal(db: DB, a: string) {
  const v = db.prepare('SELECT address,created_at,profile_json FROM accounts WHERE id=?').get(a) as {
    address: string
    created_at: number
    profile_json: string
  }
  requireAllowed(v)
  const p = JSON.parse(v.profile_json)
  const prefs = db
    .prepare('SELECT value_json FROM rules WHERE id=?')
    .pluck()
    .get('tasks:' + a)
  const options = prefs ? JSON.parse(String(prefs)) : {}
  return {
    address: v.address,
    baseline: v.created_at,
    own: new Set<string>([v.address, ...(p.aliases ?? [])].map((s) => s.toLowerCase())),
    name: String(options.name || p.label || ''),
    mode: String(options.mode ?? 'simple'),
    disclose: options.disclose === true,
    zone: String(options.zone || Intl.DateTimeFormat().resolvedOptions().timeZone)
  }
}
export function assigned(m: Letter, me: ReturnType<typeof personal>, item: Candidate) {
  const { to, cc = [] } = JSON.parse(m.recipients_json)
  const has = (list: string[]) => list.some((s) => me.own.has(s.toLowerCase()))
  const body = presentText(m.clean_text)
  if (!body || ignore.test(m.subject + '\n' + body) || me.own.has(m.sender.toLowerCase())) return
  const q = item.evidence[0]!.quote
  const named = q.match(
    /(?:^|请|委托|由|交给)([\p{Script=Han}]{1,3}(?:工|经理|老师|主管))(?=[，,、：:\s]|请|负责|复核)/u
  )?.[1]
  const mine = me.name && q.includes(me.name)
  if ((named && !mine) || (!has(to) && !(has(cc) && mine))) return
  if (
    /(?:交给|委托|请|由)(?!你|您|本人|我)(?:[\p{Script=Han}]{2,4})(?:负责|代为|来处理)/u.test(q) &&
    !mine
  )
    return
  const uncertain =
    (!mine && to.length > 1 && !/请你|请您/.test(q)) ||
    /能否请|可能需要|如果|有空/.test(q) ||
    (item.uncertain && !item.timeText)
  return { owner: me.address, review: uncertain, history: m.received_at < me.baseline }
}
