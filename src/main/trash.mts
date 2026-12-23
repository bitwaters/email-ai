import { randomUUID } from 'node:crypto'
import { moveInput, trashConfirm } from '../shared/inbox.ts'

// The main process owns this short-lived, single-use authorization. The
// renderer cannot broaden a confirmed batch or supply another revision.
export function trashApproval() {
  let grant: { id: string; request: string; until: number } | undefined
  function clear() {
    grant = undefined
  }
  async function confirm(raw: unknown, ask: (count: number) => Promise<boolean>) {
    const parsed = trashConfirm.safeParse(raw)
    clear()
    if (!parsed.success) return
    if (!(await ask(parsed.data.items.length))) return
    const id = randomUUID()
    grant = { id, request: JSON.stringify(parsed.data), until: Date.now() + 30000 }
    return id
  }
  function consume(raw: unknown) {
    const match = moveInput.safeParse(raw)
    if (!match.success || match.data.action !== 'trash') return false
    const saved = grant
    clear()
    const { approvalId, items, intentId } = match.data
    return (
      !!saved &&
      saved.id === approvalId &&
      saved.until > Date.now() &&
      saved.request === JSON.stringify(trashConfirm.parse({ items, intentId, purpose: 'trash' }))
    )
  }
  return { clear, confirm, consume }
}
