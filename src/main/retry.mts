import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { stopChoice, followup, proof, retry, type Send } from '../shared/delivery.ts'
export function retryApproval() {
  let seen: Send | undefined
  let token: { key: string; id: string; expires: number; digest: string } | undefined
  function clear() {
    seen = undefined
    token = undefined
  }
  function observe(item: Send) {
    seen = item
  }
  async function confirm(raw: unknown, ask: (detail: string) => Promise<boolean>) {
    const stop = stopChoice.extend({ purpose: z.literal('stopTracking') }).safeParse(raw)
    if (stop.success) {
      const s = seen,
        v = stop.data.send
      if (
        !s ||
        s.stoppedAt != null ||
        !s.reviewed ||
        v.revision !== s.revision ||
        v.accountId !== s.accountId ||
        v.id !== s.id
      )
        return
      const unresolved = s.results.filter((a) => a.state === 'unknown')
      if (
        !unresolved.length ||
        !(await ask(
          s.detail +
            '\n结果未知 ' +
            unresolved.map((a) => a.address).join('，') +
            '\n永久禁止原任务重试，另发可能重复。保留未知结果和证据，单独清除账号后才删除。'
        )) ||
        seen !== s
      )
        return
      const id = randomUUID()
      token = { key: 'stop', id, expires: Date.now() + 30000, digest: JSON.stringify({ send: v }) }
      seen = undefined
      return id
    }
    const a = seen,
      parsed = followup.safeParse(raw)
    if (!parsed.success || !a || a.stoppedAt != null) return
    const { purpose, ...choice } = parsed.data
    if (a.accountId !== choice.accountId || a.id !== choice.id || a.revision !== choice.revision) return
    const selected = choice.recipientAddresses
    if (
      choice.action === 'retryFailed' &&
      (!selected ||
        !selected.every((address) =>
          a.results.some((x) => x.state === 'failed' && x.address === address)
        ) ||
        new Set(selected).size !== selected.length)
    )
      return
    if (
      !(await ask(
        a.detail +
          '\n' +
          (selected ? '仅重试明确失败的地址\n' + selected.join('\n') : '重新确认当前任务')
      )) ||
      seen !== a
    )
      return
    const id = randomUUID()
    token = { key: a.reviewKey, id, expires: Date.now() + 30000, digest: JSON.stringify(choice) }
    seen = undefined
    return id
  }
  function consume(input: unknown) {
    const r = z.union([retry.extend(proof.shape), stopChoice.extend(proof.shape)]).safeParse(input)
    if (!r.success || !token || token.id !== r.data.approvalId) return ''
    const { approvalId, ...choice } = r.data
    const saved = token
    clear()
    return saved.expires > Date.now() && saved.digest === JSON.stringify(choice) ? saved.key : ''
  }
  return { observe, confirm, consume, clear }
}
