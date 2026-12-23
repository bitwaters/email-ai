import { families, points } from './format.ts'
import { z } from 'zod'
import { reference } from './messages.ts'
const account = reference.pick({ accountId: true })
export const composeRequest = account
  .extend({ mode: z.enum(['new', 'reply', 'replyAll', 'forward']), source: reference.optional() })
  .refine((r) => (r.mode === 'new' ? !r.source : r.source?.accountId === r.accountId))
export const version = reference.extend({ revision: z.int().nonnegative() })
const addr = z
  .string()
  .max(320)
  .regex(/^[^\r\n\0]*$/)
const recipient = z.strictObject({ address: addr, label: addr.optional() })
export const envelope = z.strictObject({
  identityId: z.email(),
  to: z.array(recipient).max(100),
  cc: z.array(recipient).max(100),
  bcc: z.array(recipient).max(100),
  subject: z
    .string()
    .max(16384)
    .regex(/^[^\r\n\0]*$/)
})
const data = z.record(z.string(), z.json())
export const fontDefaults = z.strictObject({
  font: z.string().refine((f) => families.includes(f)),
  size: z.string().refine((s) => points.some((n) => s === n + 'pt'))
})
export const editor = fontDefaults.extend({
  doc: data,
  signature: z.string().max(4096),
  quote: z.string().max(2000000),
  includeQuote: z.boolean()
})
export const content = version.extend({
  mode: composeRequest.shape.mode,
  source: reference.optional(),
  envelope,
  editor,
  attachments: z.array(reference).max(100),
  privateState: data
})
export const fileMeta = z.strictObject({
  id: reference.shape.id,
  name: z.string().max(1024),
  inline: z.boolean(),
  mime: z.string().max(256),
  bytes: z.int().nonnegative()
})
export type Part = z.infer<typeof fileMeta>
export const upload = z.strictObject({
  draft: version,
  ticket: z.uuid(),
  inline: z.boolean(),
  name: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^\/\\\p{C}]+$/u),
  mime: z
    .string()
    .max(128)
    .regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i),
  bytes: z.instanceof(Uint8Array).refine((a) => a.byteLength <= 50 * 1024 * 1024),
  doc: data.optional(),
  replaceId: reference.shape.id.optional()
})
export function images(doc: unknown) {
  const ids = new Set<string>()
  function walk(raw: unknown, depth: number) {
    if (!raw || typeof raw !== 'object' || depth > 40) throw Error('INPUT')
    const n = raw as { type: string; attrs?: { src?: string }; content?: unknown[] }
    if (n.type === 'image') {
      const m = /^cid:([a-f0-9-]{36})@relay.local$/.exec(n.attrs?.src ?? '')
      if (!m) throw Error('INPUT')
      ids.add(m[1]!)
    }
    n.content?.forEach((c) => walk(c, depth + 1))
  }
  walk(doc, 0)
  return ids
}
export const draftView = content.extend({
  parts: z.array(fileMeta),
  identities: z.array(z.email()),
  original: z
    .strictObject({
      from: z.email(),
      replyTo: z.email().optional(),
      to: z.array(z.email()),
      cc: z.array(z.email()),
      subject: z.string(),
      text: z.string(),
      missing: z.array(z.string()),
      inReplyTo: z.string().optional(),
      references: z.array(z.string())
    })
    .optional()
})
export const draftGet = reference.extend({ revision: z.int().positive().optional() })
const list = z.strictObject({
  items: z.array(version.extend({ subject: z.string(), updatedAt: z.int() })),
  incomplete: z.boolean()
})
export type DraftList = z.infer<typeof list>
export const check = z.strictObject({
  checkId: z.uuid(),
  detail: z.string(),
  risks: z.array(
    z.strictObject({
      level: z.enum(['normal', 'notice', 'warning', 'high']),
      blocking: z.boolean(),
      reason: z.string(),
      field: z.string().optional()
    })
  )
})
export const writingInputs = {
  'composer:check': z.strictObject({ draft: version, strict: z.boolean() }),
  'composer:preview': version,
  'composer:remote': z.strictObject({
    draft: version,
    action: z.enum(['sync', 'keepBoth', 'status', 'auto', 'manual'])
  }),
  'composer:attach': upload,
  'composer:picture': z.strictObject({ draft: version, partId: z.uuid() }),
  'composer:get': draftGet,
  'composer:list': z.strictObject({
    accountIds: z.array(reference.shape.accountId).max(100).optional()
  }),
  'composer:save': content,
  'composer:create': composeRequest
}
export const writingOutputs = {
  'composer:check': check,
  'composer:preview': z.strictObject({ text: z.string(), html: z.string() }),
  'composer:remote': z.strictObject({
    jobId: z.uuid(),
    state: z.string(),
    other: z.string(),
    automatic: z.boolean()
  }),
  'composer:attach': draftView,
  'composer:picture': z.strictObject({
    bytes: z.instanceof(Uint8Array),
    mime: z.enum(['image/png', 'image/jpeg'])
  }),
  'composer:get': draftView,
  'composer:list': list,
  'composer:save': version,
  'composer:create': draftView
}
export type DraftView = z.infer<typeof draftView>
export type ComposeRequest = z.infer<typeof composeRequest>
export type DraftContent = z.infer<typeof content>
export type Version = z.infer<typeof version>
export const decision = z.strictObject({
  draft: version,
  checkId: z.uuid(),
  intentId: z.uuid(),
  onReconnect: z.enum(['send', 'ask']),
  followupAt: z.int().positive().optional(),
  undoSeconds: z
    .union([z.literal(0), z.literal(5), z.literal(10), z.literal(20), z.literal(30)])
    .optional()
})
export const approve = decision.extend({ purpose: z.literal('send') })
export type Decision = z.infer<typeof decision>
export type Check = z.infer<typeof check>
export type Risk = Check['risks'][number]
