import { randomUUID } from 'node:crypto'
import { approve, decision, type Version, type Check } from '../shared/writing.ts'
export function sendApproval() {
  let seen: { draft: Version; check: Check; expires: number } | undefined
  let grant: { request: string; id: string; expires: number } | undefined
  function clear() {
    seen = undefined
    grant = undefined
  }
  function observe(draft: Version, check: Check) {
    clear()
    if (!check.risks.some((r) => r.blocking)) seen = { draft, check, expires: Date.now() + 120000 }
  }
  async function confirm(raw: unknown, ask: (detail: string) => Promise<boolean>) {
    const parsed = approve.safeParse(raw)
    grant = undefined
    if (!parsed.success || !seen || seen.expires <= Date.now()) return
    const { purpose, ...request } = parsed.data
    const source = seen
    if (
      request.checkId !== source.check.checkId ||
      JSON.stringify(request.draft) !== JSON.stringify(source.draft)
    )
      return
    const detail = [
      source.check.detail,
      '撤销期 ' + (request.undoSeconds ?? 5) + ' 秒',
      request.onReconnect === 'send' ? '短时断网允许自动续发' : '联网后提醒确认',
      request.followupAt ? '跟进 ' + new Date(request.followupAt).toLocaleString() : ''
    ].join('\n')
    if (!(await ask(detail)) || seen !== source || source.expires <= Date.now()) return
    seen = undefined
    const id = randomUUID()
    grant = { id, expires: Date.now() + 30000, request: JSON.stringify(request) }
    return id
  }
  function consume(raw: unknown) {
    const parsed = decision.extend({ approvalId: approve.shape.intentId }).safeParse(raw)
    if (!parsed.success || !grant || parsed.data.approvalId !== grant.id) return false
    const { approvalId, ...d } = parsed.data
    const token = grant
    grant = undefined
    return token.expires > Date.now() && JSON.stringify(d) === token.request
  }
  return { observe, consume, confirm, clear }
}
