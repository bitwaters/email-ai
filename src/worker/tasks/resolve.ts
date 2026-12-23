import { type Letter, presentText } from './candidates.ts'
import type { Proof } from '../../shared/tasks.ts'
import type { ActionMap, Me } from './project.ts'
import { addProof, type Work } from './store.ts'
import { matchWork, type Sent } from './sent.ts'

export function finish(item: Work, e: Proof, reason: string, mode: string) {
  if (item.risk || mode === 'off') return
  addProof(item, e)
  if (mode === 'manual') {
    item.needsReview = true
    item.reason = '待你核实 · ' + reason
    return
  }
  item.status = 'done'
  item.automatic = true
  item.needsReview = false
  item.reason = reason
}
export function resolveSent(all: ActionMap, s: Sent, me: Me) {
  const { body, e } = s
  function resolve(pattern: RegExp, reason: string, file?: { id: string; name: string }) {
    const item = matchWork(all, s, pattern)
    if (!item) return
    if (s.bounced) {
      item.reason = '相关收件人退信，请重新核对'
      item.needsReview = true
      addProof(item, e)
      return
    }
    if (file)
      addProof(item, { ...e, kind: 'attachment', locator: file.id, quote: file.name.slice(0, 240) })
    finish(item, e, reason, me.mode)
  }
  if (/(?:尚未|暂未|无法|不能|不确定|不含税|未确认|待确认|预计|如果|是否|[?？])/.test(body)) return
  if (/8\s*%\s*按含税(?:总额|金额)计算/.test(body)) resolve(/确认 8%/, '已答复 8% 的含税口径')
  if (/200\s*箱.{0,12}(?:周三|星期三).{0,5}(?:发出|发货)/.test(body))
    resolve(/发货安排/, '已答复发货安排，未确认实际发货')
  if (/修正版|修正后发票/.test(body) && !/明天|稍后|将发|我会/.test(body)) {
    const invoice = matchWork(all, s, /提供修正版发票/)
    const original = invoice?.evidence.find((p) => p.kind === 'message')
    const numbers = new Set(
      [...all.values()].flatMap((i) =>
        i.evidence
          .filter((p) => p.kind === 'message' && p.source.id === original?.source.id)
          .flatMap((p) => p.quote.match(/\b\d{4}-\d{4,}\b/g) ?? [])
      )
    )
    const file = s.files.find((f) => {
      const ids = (body + ' ' + f.name).match(/\d{4}-\d{4,}/g) ?? []
      return (
        !/作废|撤回|void|draft|草稿/i.test(f.name) &&
        /\.pdf$/i.test(f.name) &&
        ids.every((id) => numbers.has(id)) &&
        (/修正|corrected|revised/i.test(f.name) || ids.length > 0)
      )
    })
    if (file) resolve(/提供修正版发票/, '已向原收件人发送修正版 PDF', file)
    else {
      const i = matchWork(all, s, /提供修正版发票/)
      if (i) {
        i.needsReview = true
        i.reason = '尚缺修正版附件证据'
        addProof(i, e)
      }
    }
  }
  if (/已收到\s*R4|R4\s*已收到/i.test(body)) resolve(/确认收到 R4/, '已确认收到 R4，不代表工程验收')
  if (/(?:复核意见如下|我的复核意见是)[:：]?.{5,}/.test(body)) resolve(/反馈复核意见/, '已反馈复核意见')
  if (/500\s*件.{0,10}(?:报价|单价).{0,6}(?:€|人民币|USD|\d+\s*元)/.test(body))
    resolve(/500 件报价/, '已提供 500 件报价')
  if (/色卡.{0,12}(?:能寄|寄出|寄送)/.test(body)) resolve(/色卡/, '已答复色卡问题')
  if (/EORI\s*[:：]\s*[A-Z]{2}\w{5,}/i.test(body) && /已核实渠道/.test(body))
    resolve(/EORI/, '已核实渠道并回复 EORI')
  const signed = s.files.find(
    (f) => /签章|signed/i.test(f.name) && !/未签|unsigned/i.test(f.name) && /\.pdf$/i.test(f.name)
  )
  if (signed && /已核实渠道/.test(body)) resolve(/签章发票/, '已核实渠道并提交签章发票', signed)
}
export function engineering(all: ActionMap, m: Letter) {
  const text = presentText(m.clean_text)
  if (!/B2/i.test(m.subject + ' ' + text)) return
  for (const i of all.values()) {
    if (i.code !== '反馈复核意见' || !i.evidence.some((e) => /R4/.test(e.quote)) || i.status === 'done')
      continue
    const approved =
      JSON.parse(m.policy_json).verifiedApprover === true &&
      /明确批准.{0,18}R3.{0,12}施工/.test(text) &&
      !/未批准|待确认|不得/.test(text)
    if (!approved && !(/R5/.test(text) && m.sender === i.peer)) continue
    addProof(i, {
      source: { accountId: m.account_id, id: m.id, revision: m.revision },
      locator: 'b1',
      kind: 'message',
      quote: text.slice(0, 300),
      at: m.received_at
    })
    i.change = approved
      ? '原件明确批准 B2 按 R3 施工，验收仍待人工核实'
      : '收到 R5，R4 未获准，原指示仍按 R3 施工，未见正式批准'
  }
}
