import { hash } from '../ai/gateway.ts'
import type { ActionMap, Me } from './project.ts'
import type { Sent } from './sent.ts'
import { addProof, makeWork, proof, type Work } from './store.ts'
import { presentText, type Letter } from './candidates.ts'
import { day } from './time.ts'
export function follow(all: ActionMap, s: Sent, me: Me, related?: Work) {
  if (!s.follow || s.bounced) return
  const id = hash(['reminder', s.key, s.recipient])
  const i =
    related ??
    makeWork(
      s.e.source.accountId,
      id,
      '跟进 ' + s.recipient,
      s.recipient,
      s.at,
      'follow',
      s.thread,
      s.recipient
    )
  i.owner = i.person = s.recipient
  i.status = 'waiting'
  i.header = s.key
  i.reason = '已发询问，到期仅提醒，不会自动发送'
  i.timeDetails.followup = {
    original: new Date(s.follow).toISOString(),
    at: s.follow,
    localDate: day(s.follow, me.zone),
    zone: me.zone,
    precision: 'instant'
  }
  addProof(i, s.e)
  all.set(i.key, i)
}
export function replied(all: ActionMap, m: Letter) {
  const body = presentText(m.clean_text)
  if (
    !body ||
    /自动回复|休假|out of office|自动回执|稍后|还没确认|已读|^收到[。！]?$|^谢谢[。！]?$/i.test(
      m.subject + '\n' + body
    ) ||
    !/(?:确认|已提交|可以|已提供|已发|同意|拒绝|不能|资料|回复|见附件|attached|confirmed|approved)/i.test(
      body
    )
  )
    return
  const headers = JSON.parse(m.headers_json)
  for (const v of all.values()) {
    if (
      v.code !== 'follow' ||
      v.status !== 'waiting' ||
      v.peer !== m.sender ||
      !v.header ||
      !(headers.inReplyTo === v.header || headers.references?.includes(v.header))
    )
      continue
    v.owner = '我'
    v.status = 'pending'
    v.title = '核对 ' + m.sender + ' 的回复'
    v.reason = '已收到实质答复，请核对内容'
    v.change = '已结束等待，转入待我核对'
    delete v.timeDetails.followup
    addProof(v, proof(m, body))
  }
}
