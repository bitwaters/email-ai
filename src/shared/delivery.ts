import { z } from 'zod'
import { version, decision, draftView } from './writing.ts'
export const send = version.extend({
  draft: version,
  state: z.enum([
    'undo',
    'offline',
    'confirm',
    'ready',
    'submitting',
    'unknown',
    'accepted',
    'partial',
    'failed',
    'cancelled'
  ]),
  stoppedAt: z.int().optional(),
  copyState: z.enum(['pending', 'saved', 'failed', 'unknown', 'local']),
  undoUntil: z.int(),
  subject: z.string(),
  retryable: z.boolean(),
  reviewed: z.boolean(),
  superseded: z.boolean(),
  detail: z.string(),
  reviewKey: z.string(),
  results: z.array(
    z.strictObject({
      address: z.string(),
      state: z.enum(['pending', 'accepted', 'failed', 'unknown', 'bounced'])
    })
  )
})
export const proof = z.strictObject({ approvalId: z.uuid() })
export const retry = version.extend({
  intentId: z.uuid(),
  action: z.enum(['resume', 'retryFailed']),
  recipientAddresses: z.array(z.email()).nonempty().optional()
})
export type Retry = z.infer<typeof retry>
export const followup = retry.extend({ purpose: z.literal('resend') })
export const stopChoice = z.strictObject({ send: version })
const job = z.strictObject({ jobId: z.uuid() })
export const deliveryInputs = {
  'outbox:reconcile': version,
  'outbox:repairCopy': version,
  'outbox:stopTracking': stopChoice.extend(proof.shape),
  'outbox:redraft': version,
  'outbox:confirm': retry.extend(proof.shape),
  'outbox:cancel': version,
  'outbox:list': z.strictObject({ accountId: version.shape.accountId.optional() }),
  'outbox:get': version.omit({ revision: true }),
  'composer:queue': decision.extend(proof.shape)
}
export const deliveryOutputs = {
  'outbox:reconcile': job,
  'outbox:repairCopy': job,
  'outbox:stopTracking': send,
  'outbox:redraft': draftView,
  'outbox:confirm': send,
  'outbox:cancel': send,
  'outbox:get': send,
  'outbox:list': z.strictObject({ items: z.array(send), incomplete: z.boolean() }),
  'composer:queue': send
}
export type Send = z.infer<typeof send>
