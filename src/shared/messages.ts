import { z } from 'zod'

export const reference = z.strictObject({
  accountId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
})
export type Ref = z.infer<typeof reference>
export const sample: Ref = { accountId: 'local-demo', id: 'notice-0412' }
export const ownsSample = (ref: Ref) => ref.accountId === sample.accountId && ref.id === sample.id

const address = z.strictObject({ address: z.email(), label: z.string().optional() })
export const detail = reference.extend({
  subject: z.string(),
  revision: z.int().positive(),
  from: address,
  time: z.int(),
  unread: z.boolean(),
  flagged: z.boolean(),
  attachmentCount: z.int().nonnegative(),
  to: z.array(address),
  cc: z.array(address),
  renderTicket: z.string(),
  blocks: z.array(z.strictObject({ blockId: z.string(), text: z.string() })),
  files: z.array(
    reference.extend({
      name: z.string(),
      kind: z.string(),
      bytes: z.int().nonnegative().optional(),
      state: z.string(),
      risk: z.string()
    })
  ),
  replyTo: address.optional(),
  warnings: z.array(z.string())
})
export type Detail = z.infer<typeof detail>
export const request = z.strictObject({ ticket: z.uuid(), ref: reference })
export const reply = z.strictObject({ ticket: z.uuid(), message: detail.nullable() })
