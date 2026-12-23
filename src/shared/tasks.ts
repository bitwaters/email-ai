import { z } from 'zod'
import { reference } from './messages.ts'
import { version } from './writing.ts'
const text = z.string().trim().min(1).max(300)
const date = z.iso.date()
export const detail = z.strictObject({
  original: text,
  precision: z.enum(['instant', 'date', 'ambiguous']),
  localDate: date.optional(),
  zone: text.optional(),
  at: z.int().optional()
})
export type When = z.infer<typeof detail>
const times = z.strictObject({
  due: detail.optional(),
  promised: detail.optional(),
  shipment: detail.optional(),
  followup: detail.optional(),
  snoozed: detail.optional()
})
const evidence = z.strictObject({
  source: version,
  kind: z.enum(['message', 'sent', 'attachment', 'user']),
  locator: text,
  quote: z.string().max(4096),
  at: z.int()
})
export type Proof = z.infer<typeof evidence>
const priority = z.enum(['urgent', 'important', 'normal'])
export const task = version.extend({
  title: text,
  owner: text,
  status: z.enum(['pending', 'waiting', 'done']),
  commitment: z.boolean(),
  needsReview: z.boolean(),
  priority,
  timeDetails: times,
  evidence: z.array(evidence),
  reason: text,
  history: z.boolean(),
  automatic: z.boolean(),
  updatedAt: z.int(),
  dueAt: z.int().optional(),
  promisedAt: z.int().optional(),
  followupAt: z.int().optional(),
  snoozedUntil: z.int().optional(),
  change: z.string().optional(),
  person: z.string().optional(),
  risk: z.boolean().optional()
})
export type Task = z.infer<typeof task>
const part = z.strictObject({
  title: text,
  indices: z.array(z.int().nonnegative()).min(1),
  due: date.optional()
})
export const mutation = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('edit'),
    todo: version,
    title: text,
    priority,
    due: date.nullable().optional()
  }),
  z.strictObject({ action: z.literal('merge'), todo: version, other: version }),
  z.strictObject({ action: z.literal('split'), todo: version, parts: z.array(part).min(2).max(12) }),
  z.strictObject({ action: z.enum(['snooze', 'followup']), todo: version, date }),
  z.strictObject({ action: z.literal('wait'), todo: version, person: z.email() }),
  z.strictObject({ action: z.enum(['complete', 'restore', 'confirm', 'dismiss']), todo: version })
])
export type Mutation = z.infer<typeof mutation>
export const make = reference
  .pick({ accountId: true })
  .extend({ title: text, source: reference.optional(), due: date.optional() })

const account = reference.pick({ accountId: true })
const prefs = account.extend({
  name: z.string().trim().max(48),
  mode: z.enum(['simple', 'manual', 'off']),
  zone: z.string().min(1).max(64),
  disclose: z.boolean(),
  revision: z.int().nonnegative()
})
const target = z.enum(['disabled', 'desk', 'phone'])
const counts = z.strictObject({
  pending: z.int(),
  today: z.int(),
  late: z.int(),
  follow: z.int(),
  review: z.int(),
  commitment: z.int(),
  waiting: z.int()
})
const list = z.array(task)
const digest = z.strictObject({
  localDay: date,
  counts,
  items: list,
  sections: z.array(z.strictObject({ name: text, ids: z.array(z.string()) })),
  updatedAt: z.int(),
  incomplete: z.boolean(),
  disabled: z.boolean(),
  target,
  preferences: z.array(prefs)
})
const preview = z.strictObject({
  previewId: z.uuid(),
  targetLabel: text,
  redactedContent: text,
  counts,
  expiresAt: z.int()
})
const token = z.strictObject({ previewId: z.uuid() })
export const todoInputs = {
  'todos:list': z.strictObject({
    accountId: z.string().optional(),
    status: task.shape.status.optional(),
    commitment: z.boolean().optional(),
    needsReview: z.boolean().optional()
  }),
  'todos:digest': z.strictObject({}),
  'todos:configure': z.union([prefs, z.strictObject({ target })]),
  'todos:create': make,
  'todos:change': mutation,
  'todos:previewPush': z.strictObject({ localDay: date }),
  'todos:push': token,
  'todos:cancel': token
}
export const todoOutputs = {
  'todos:list': list,
  'todos:digest': digest,
  'todos:configure': z.boolean(),
  'todos:create': task,
  'todos:change': list,
  'todos:previewPush': preview,
  'todos:push': z.boolean(),
  'todos:cancel': z.boolean()
}
export type Board = z.output<typeof digest>
export type Preview = z.output<typeof preview>
export type TodoCalls = {
  [K in keyof typeof todoInputs as K extends `todos:${infer N}` ? N : never]: (
    input: z.input<(typeof todoInputs)[K]>
  ) => Promise<import('../../docs/v1.4/contracts/mail-api').Result<z.output<(typeof todoOutputs)[K]>>>
}
