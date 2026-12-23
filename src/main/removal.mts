import { randomUUID } from 'node:crypto'
import { confirmRemoval, removeInput, type Plan } from '../shared/removal.ts'
export function removalApproval() {
  const plans = new Map<string, Plan>()
  let grant:
    { id: string; planId: string; accountId: string; action: string; expires: number } | undefined
  function clear() {
    grant = undefined
    plans.clear()
  }
  function observe(plan: Plan) {
    plans.set(plan.accountId, plan)
  }
  async function confirm(raw: unknown, ask: (plan: Plan, purge: boolean) => Promise<boolean>) {
    const parsed = confirmRemoval.safeParse(raw)
    if (!parsed.success) return
    const { planId, accountId, action } = parsed.data
    const plan = plans.get(accountId)
    if (!plan || plan.planId !== planId) return
    grant = undefined
    if (!(await ask(plan, action === 'purgeLocal')) || plans.get(accountId) !== plan) return
    const id = randomUUID()
    grant = { id, accountId, planId, action, expires: Date.now() + 30000 }
    return id
  }
  function consume(raw: unknown) {
    const parsed = removeInput.safeParse(raw)
    const current = grant
    grant = undefined
    if (!current || !parsed.success) return false
    const { accountId, action, planId, approvalId } = parsed.data
    if (
      current.expires <= Date.now() ||
      current.id !== approvalId ||
      current.planId !== planId ||
      current.accountId !== accountId ||
      current.action !== action ||
      plans.get(accountId)?.planId !== planId
    )
      return false
    plans.delete(accountId)
    return true
  }
  return { clear, observe, confirm, consume }
}
