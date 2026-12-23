import { type Letter, presentText } from './candidates.ts'
import type { ActionMap, Me } from './project.ts'
import type { Sent } from './sent.ts'
import { addProof, proof } from './store.ts'
import { finish } from './resolve.ts'
export const asking = /预计付款日|预计付款时间|预计何时付款|何时付款|付款日期/
const actual = (s: string) => s.match(/\d{4}-\d{2}-\d{2}|\d{1,2}\s*月\s*\d{1,2}\s*日/)?.[0]
export function inquiry(all: ActionMap, s: Sent, me: Me) {
  const list = [...all.values()].filter(
    (v) => v.code === '联系客户确认预计付款日' && v.status !== 'done'
  )
  const open = list.filter((v) => v.peer !== s.recipient && !v.answer)
  if (asking.test(s.body) && /请|能否|[?？]/.test(s.body) && open.length === 1) {
    const i = open[0]!
    if (s.bounced) {
      i.needsReview = true
      i.reason = '询问退信，请重新联系客户'
      addProof(i, s.e)
      return
    }
    i.status = 'waiting'
    i.person = i.owner = s.recipient
    i.reason = '已向客户询问预计付款日'
    i.history = false
    i.needsReview = false
    addProof(i, s.e)
    return i
  }
  for (const i of list) {
    if (
      i.peer === s.recipient &&
      i.answer &&
      actual(s.body) === i.answer &&
      /付款/.test(s.body) &&
      !/未确认|[?？]/.test(s.body)
    ) {
      if (s.bounced) {
        i.needsReview = true
        i.reason = '告知邮件退信，仍待告知'
        addProof(i, s.e)
      } else finish(i, s.e, '已将客户预计付款日期告知询问人，不代表到账', me.mode)
    }
  }
}
export function response(all: ActionMap, m: Letter, me: Me) {
  const text = presentText(m.clean_text)
  if (
    /休假|自动回复|out of office|自动回执|尚未确认|还没确认|稍后|未确定|[?？]/i.test(
      m.subject + ' ' + text
    )
  )
    return
  const date = actual(text)
  if (!date || !/付款/.test(text)) return
  const matches = [...all.values()].filter(
    (i) => i.status === 'waiting' && i.code === '联系客户确认预计付款日' && i.person === m.sender
  )
  if (matches.length !== 1) return
  const i = matches[0]!
  i.status = 'pending'
  i.owner = me.address
  i.person = i.peer
  i.answer = date
  i.title = '告知询问人预计付款日'
  i.reason = '客户回复预计付款日 ' + date + '，待告知 ' + i.peer
  delete i.timeDetails.followup
  addProof(i, proof(m, text))
}
