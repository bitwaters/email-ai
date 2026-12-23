import { z } from 'zod'
const scope = z.strictObject({ accountId: z.uuid() })
const count = z.int().nonnegative()
export const inspection = scope
export const removal = scope.extend({
  planId: z.uuid(),
  revision: z.int().positive(),
  localDrafts: count,
  localArchives: count,
  unresolvedSends: count,
  pendingCharges: count,
  stoppedSends: count,
  affectedSearches: count,
  localFiles: count,
  pendingChanges: count,
  localMessages: count
})
export const choice = scope.extend({ planId: z.uuid(), action: z.enum(['disconnect', 'purgeLocal']) })
export const confirmRemoval = choice.extend({ purpose: z.literal('remove') })
export const removeInput = choice.extend({ approvalId: z.uuid() })
export type Plan = z.infer<typeof removal>
