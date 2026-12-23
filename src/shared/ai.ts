import { z } from 'zod'
export const labels = {
  identity: '个人身份',
  style: '写作风格',
  term: '术语与行业知识',
  contact: '联系人与组织',
  project: '项目背景',
  decision: '事实与决策',
  progress: '事项与进度',
  session: '当前会话'
}
const category = z.enum(Object.keys(labels) as [keyof typeof labels, ...(keyof typeof labels)[]])
const id = z.string().min(1).max(150)
const version = z.strictObject({ id, revision: z.int().positive() })
const content = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
export const entry = z.strictObject({
  category,
  text: content,
  scope: z.enum(['global', 'account', 'contact', 'project', 'session']),
  name: z.string().trim().max(128),
  localOnly: z.boolean(),
  until: z.int().positive().optional(),
  source: version.optional()
})
export const note = entry.extend({
  id: z.uuid(),
  revision: z.int().positive(),
  origin: z.enum(['user', 'mail', 'behavior', 'import']),
  state: z.enum(['pending', 'confirmed', 'rejected', 'expired', 'deleted', 'suspended']),
  at: z.int()
})
const account = z.strictObject({ accountId: id })
export const prefs = z.strictObject({ memory: z.boolean(), disabledMemory: z.array(category).max(8) })
const control = account.extend({
  noRead: z.boolean().optional(),
  noWrite: z.boolean().optional(),
  temporary: z.boolean().optional()
})
export const action = z.discriminatedUnion('action', [
  control.extend({ action: z.literal('save'), item: entry }),
  control.extend({ action: z.literal('correct'), target: version, text: content }),
  control.extend({ action: z.enum(['confirm', 'reject', 'expire', 'delete']), target: version }),
  control.extend({ action: z.literal('rollback'), target: version, to: z.int().positive() })
])
const amount = z.int().min(0).max(1_000_000_000_000)
export const limits = z.strictObject({
  day: amount.default(2_000_000),
  month: amount.default(30_000_000),
  single: amount.default(1_000_000),
  initial: amount.default(1_000_000),
  manualReserve: amount.default(0)
})
const usage = z.strictObject({
  caps: limits,
  day: amount,
  month: amount,
  reviewAt: z.int().nullable(),
  rows: z.array(
    z.strictObject({ day: id, model: id, kind: id, count: z.int(), cost: amount, unknown: z.int() })
  )
})
export const aiInputs = {
  'ai:usage': account.extend({ start: z.int(), end: z.int() }),
  'ai:limits': limits,
  'ai:probe': account,
  'memory:list': account,
  'memory:history': account.extend({ id: z.uuid() }),
  'memory:preview': control.extend({ source: version.optional(), session: id.optional() }),
  'memory:preferences': account.extend({ revision: z.int().nonnegative(), prefs }),
  'memory:change': action,
  'memory:transfer': account.extend({ mode: z.enum(['export', 'restore']) }),
  'memory:apply': account.extend({ planId: z.uuid() })
}
const transfer = z.strictObject({
  count: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  planId: z.uuid().optional()
})
export const aiOutputs = {
  'ai:usage': usage,
  'ai:limits': limits,
  'ai:probe': z.strictObject({ model: id, ok: z.literal(true) }),
  'memory:list': z.strictObject({ items: z.array(note), prefs, revision: z.int() }),
  'memory:history': z.array(note),
  'memory:preview': z.array(note),
  'memory:preferences': prefs,
  'memory:change': note,
  'memory:transfer': transfer,
  'memory:apply': transfer
}
export type Note = z.infer<typeof note>
export type Entry = z.infer<typeof entry>
export type Change = z.infer<typeof action>
export type Preferences = z.infer<typeof prefs>
export type Usage = z.infer<typeof usage>
