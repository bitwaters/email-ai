import { z } from 'zod'
const title = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[^\p{C}]+$/u)
export const ruleQuery = z.strictObject({ area: z.literal('rules') })
export const categoryList = z
  .array(z.strictObject({ id: z.uuid(), name: title, contains: title }))
  .max(30)
  .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length)
export type Category = z.infer<typeof categoryList>[number]
export const ruleState = z.strictObject({
  revision: z.int().nonnegative(),
  data: z.strictObject({ categories: categoryList })
})
export const ruleEdit = ruleQuery.extend({
  revision: ruleState.shape.revision,
  patch: ruleState.shape.data
})
