import { z } from 'zod'
import { detail, reference } from './messages.ts'

export const message = detail.pick({
  accountId: true,
  id: true,
  revision: true,
  subject: true,
  from: true,
  time: true,
  unread: true,
  flagged: true,
  attachmentCount: true
})
export const listQuery = z.strictObject({
  category: z.uuid().optional(),
  accountIds: z.array(reference.shape.accountId).min(1).max(100).optional(),
  folderId: z.string().max(128).optional(),
  unread: z.boolean().optional(),
  starred: z.boolean().optional(),
  archived: z.boolean().optional(),
  cursor: z.string().max(260).optional(),
  limit: z.int().min(1).max(200).optional()
})
export const messageList = z.strictObject({
  items: z.array(message),
  next: z.string().optional(),
  incomplete: z.boolean()
})
export const scope = z.strictObject({ accountId: reference.shape.accountId.optional() })
export const run = scope.extend({ mode: z.enum(['refresh', 'pause', 'resume', 'retry']) })
export const job = z.strictObject({ jobId: z.uuid() })
export const syncState = z.strictObject({
  accountId: reference.shape.accountId,
  state: z.string(),
  covered: z.array(z.string()),
  failed: z.int().nonnegative(),
  lastChecked: z.int().optional()
})
export const syncChange = scope.extend({ kind: z.literal('sync'), state: z.string() })
export const versioned = reference.extend({ revision: z.int().positive() })
export const flagInput = z.strictObject({
  items: z.array(versioned).min(1).max(200),
  intentId: z.uuid(),
  action: z.enum(['seen', 'unseen', 'star', 'unstar', 'archiveLocal', 'unarchiveLocal'])
})
const moveFields = flagInput.pick({ items: true, intentId: true })
export const trashConfirm = moveFields.extend({ purpose: z.literal('trash') })
export const moveInput = z.discriminatedUnion('action', [
  moveFields.extend({ action: z.literal('trash'), approvalId: z.uuid() }),
  moveFields.extend({ action: z.literal('restore') })
])
export const changeInput = z.union([flagInput, moveInput])
export const flagOutput = z.array(
  z.strictObject({
    item: reference,
    result: z.discriminatedUnion('ok', [
      z.strictObject({ ok: z.literal(true), value: versioned }),
      z.strictObject({
        ok: z.literal(false),
        error: z.strictObject({
          code: z.enum([
            'POLICY',
            'CONFLICT',
            'UNAVAILABLE',
            'NETWORK',
            'AUTH',
            'STORAGE',
            'UNSUPPORTED',
            'NEEDS_REVIEW'
          ]),
          reason: z.string(),
          correlationId: z.uuid()
        })
      })
    ])
  })
)
