import { randomUUID } from 'node:crypto'
import { inspectSend } from '../src/worker/writing/check.ts'
import { enqueue } from '../src/worker/writing/outbox.ts'
import { saveDraft } from '../src/worker/writing/drafts.ts'
export async function choice(c, draft, settings = {}) {
  const result = await inspectSend(c.db, c.vault, draft, false)
  return { draft, checkId: result.checkId, intentId: randomUUID(), onReconnect: 'send', ...settings }
}
export async function queue(c, d = c.d, settings = {}, now = () => 1000) {
  const draft = saveDraft(c.db, d)
  const request = await choice(c, draft, settings)
  const item = await enqueue(c.db, c.vault, request, true, now)
  return { item, request, draft }
}
export const versionOf = ({ accountId, id, revision }) => ({ accountId, id, revision })
export const another = (d) => ({ ...d, id: randomUUID(), revision: 0 })
import { loopback } from '../src/worker/writing/loopback.ts'
import { advance, submit, view } from '../src/worker/writing/outbox.ts'
export function wire(options = {}) {
  const sink = { messages: [], envelopes: [], ...options }
  const transport = ({ provider, from, to, raw }) => loopback(provider, from, to, raw, sink)
  return { sink, transport }
}
export async function deliver(c, item, service = wire(), now = 6000) {
  await advance(c.db, c.vault, item, true, now)
  return submit(c.db, c.vault, item, { transport: service.transport, now: () => now })
}
