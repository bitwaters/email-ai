import { z } from 'zod'
import { reference } from './messages.ts'
import { message, job, versioned } from './inbox.ts'
const ids = z.array(reference.shape.accountId).min(1).max(100)
const accounts = z.strictObject({ accountIds: ids })
const text = z.string().trim().min(1).max(512)
export const searchInput = accounts.extend({
  folderIds: ids.optional(),
  filters: z
    .strictObject({
      unread: z.boolean().optional(),
      starred: z.boolean().optional(),
      hasAttachment: z.boolean().optional(),
      field: z.enum(['sender', 'subject', 'body', 'filenames', 'translation', 'extracted']).optional()
    })
    .optional(),
  queryId: z.uuid(),
  localOnly: z.boolean(),
  text,
  limit: z.int().min(1).max(200).optional(),
  cursor: z
    .string()
    .regex(/^\d{1,8}$/)
    .optional()
})
export const rebuildInput = accounts.extend({ action: z.literal('rebuildText') })
export const searchOutput = z.strictObject({
  queryId: z.uuid(),
  incomplete: z.boolean(),
  next: z.string().optional(),
  items: z.array(
    z.strictObject({
      source: message,
      field: z.string(),
      snippet: z.string().max(1024),
      locator: z.string(),
      highlight: z.string().optional(),
      coverage: z.array(z.string()).optional(),
      exact: z.boolean(),
      attachment: reference.optional()
    })
  )
})

export const savedQuery = searchInput.omit({ queryId: true, limit: true, cursor: true })
const save = z.strictObject({ name: text, query: savedQuery })
const saved = save.extend({ id: z.uuid() })
const account = reference.pick({ accountId: true })
const model = z.enum(['device', 'device-b', 'embed'])
export const range = account.extend({
  model: model.default('device'),
  mode: z.enum(['off', 'economy', 'balanced', 'full', 'custom']).default('balanced'),
  parts: z.enum(['demand', 'selected', 'all']).default('demand'),
  selected: ids.optional(),
  folderId: reference.shape.id.optional(),
  after: z.int().optional(),
  before: z.int().optional()
})
const count = z.int().nonnegative()
const estimate = z.strictObject({
  estimateId: z.uuid(),
  space: z.string(),
  blocks: count,
  unique: count,
  remaining: count,
  skipped: count,
  messages: count,
  dimensions: count,
  bytes: count,
  overhead: count,
  free: count,
  tokens: count,
  price: count,
  micro: count,
  budget: count,
  damaged: z.boolean()
})
const control = account.extend({
  action: z.enum(['start', 'pause', 'resume', 'cancel', 'status', 'clear']),
  estimateId: z.uuid().optional(),
  model: model.optional()
})
const state = z.strictObject({
  phase: z.enum(['off', 'ready', 'running', 'paused', 'cancelled', 'error', 'complete']),
  space: z.string(),
  done: count,
  total: count,
  reason: z.string().optional(),
  micro: count
})
export type Range = z.output<typeof range>
export type Estimate = z.output<typeof estimate>
export type Status = z.output<typeof state>
const timelineScope = accounts.extend({
  scope: z.enum(['results', 'selection', 'related']),
  sources: z.array(versioned).min(1).max(200)
})
const preview = z.strictObject({
  planId: z.uuid(),
  messages: count,
  omitted: count,
  truncated: z.boolean(),
  micro: count,
  accounts: count
})
const evidence = z.strictObject({
  source: message,
  quote: z.string().max(700),
  event: z.string(),
  at: z.int(),
  locator: z.string()
})
const report = z.strictObject({
  events: evidence.array(),
  people: z.string().array(),
  conclusions: z.strictObject({ text: z.string(), citation: count }).array(),
  open: z.string().array(),
  external: z.literal(false)
})
export type Preview = z.output<typeof preview>
export type Report = z.output<typeof report>
export const searchInputs = {
  'search:parts': account,
  'search:preview': timelineScope,
  'search:timeline': preview.pick({ planId: true }),
  'search:estimate': range,
  'search:manage': control,
  'search:more': searchInput,
  'search:query': searchInput,
  'search:index': rebuildInput,
  'search:save': save,
  'search:saved': z.strictObject({}),
  'search:forget': saved.pick({ id: true })
}
export const searchOutputs = {
  'search:parts': z.array(z.strictObject({ id: z.string(), name: z.string() })),
  'search:preview': preview,
  'search:timeline': report,
  'search:estimate': estimate,
  'search:manage': state,
  'search:more': searchOutput,
  'search:query': searchOutput,
  'search:index': job,
  'search:save': z.uuid(),
  'search:saved': saved.array(),
  'search:forget': z.boolean()
}
export type SearchCalls = {
  [K in keyof typeof searchInputs as K extends `search:${infer N}` ? N : never]: (
    input: z.input<(typeof searchInputs)[K]>
  ) => Promise<import('../../docs/v1.4/contracts/mail-api').Result<z.output<(typeof searchOutputs)[K]>>>
}
export type Hit = z.output<typeof searchOutput>['items'][number]
export type Saved = z.output<typeof saved>
