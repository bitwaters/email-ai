import { z } from 'zod'
import { version } from './writing.ts'
import { reference } from './messages.ts'

const account = reference.pick({ accountId: true })
export const language = z.enum(['zh-CN', 'en', 'fr', 'ar'])
export const model = z.enum(['device', 'device-b'])
export const options = z.strictObject({
  enabled: z.boolean(),
  model,
  native: language,
  target: language,
  translation: z.boolean(),
  writing: z.boolean(),
  autoTranslate: z.boolean(),
  analysis: z.boolean(),
  strict: z.boolean()
})
export type Options = z.infer<typeof options>
const settings = options.extend({ revision: z.int().nonnegative() })
const span = z
  .strictObject({ from: z.int().nonnegative(), to: z.int().positive() })
  .refine((v) => v.from < v.to)
const token = z.strictObject({ draft: version, jobId: z.uuid() })
const text = z.string().max(4096)
export const request = token.extend({
  task: z.enum([
    'compose',
    'polish',
    'translate',
    'reply',
    'pointReply',
    'reverse',
    'revise',
    'proofread'
  ]),
  target: language,
  modelRef: model,
  range: span.optional(),
  instruction: text.optional(),
  tone: z.enum(['faithful', 'professional', 'flexible']).default('professional'),
  noRead: z.boolean().optional(),
  noWrite: z.boolean().optional(),
  temporary: z.boolean().optional(),
  choices: z.array(z.uuid()).max(50).optional()
})
export type Write = z.infer<typeof request>
const patch = z.strictObject({
  blockId: z.string(),
  from: z.int(),
  to: z.int(),
  original: text,
  replacement: text
})
export type Patch = z.infer<typeof patch>
export const proposal = z.strictObject({
  jobId: z.uuid(),
  changes: z.array(patch),
  missing: z.array(text),
  differences: z.array(text),
  memory: z.array(text),
  model
})
export type Proposal = z.infer<typeof proposal>
export const term = z.object({
  word: z.string().trim().min(1).max(80),
  value: z.string().trim().min(1).max(120),
  scope: z.enum(['global', 'account', 'contact', 'project']).default('account'),
  name: z.string().trim().max(120).default(''),
  from: language.or(z.literal('auto')).default('auto'),
  target: language,
  keep: z.boolean().default(false),
  note: z.string().trim().max(128).default('')
})
const terms = z.discriminatedUnion('action', [
  account.extend({ action: z.literal('list') }),
  account.extend({ action: z.literal('preview'), raw: z.string().max(64000) }),
  account.extend({ action: z.literal('apply'), planId: z.uuid() }),
  account.extend({ action: z.literal('remove'), id: z.uuid() })
])
const termView = z.strictObject({
  items: z.array(term.extend({ id: z.uuid() })),
  preview: z.array(term),
  skipped: z.int(),
  planId: z.uuid().optional()
})
export type Term = z.infer<typeof term>
export type TermView = z.infer<typeof termView>
export type TermRequest = z.infer<typeof terms>
const brief = z.strictObject({
  kind: z.literal('analysis'),
  source: version,
  title: text,
  category: text.optional(),
  bullets: z.array(text),
  items: z.array(
    z.strictObject({
      type: z.enum(['request', 'promise', 'waiting', 'possibleCompletion', 'notice']),
      actor: text,
      action: text,
      timeText: text.optional(),
      uncertain: z.boolean(),
      evidence: z.array(z.strictObject({ blockId: text, quote: text })).min(1)
    })
  )
})
export type Brief = z.infer<typeof brief>
export const languageInputs = {
  'ai:brief': version,
  'ai:terms': terms,
  'ai:read': version.extend({
    renderTicket: z.uuid(),
    choice: z.uuid().optional(),
    target: language.optional(),
    manual: z.boolean(),
    intent: z.uuid().optional()
  }),
  'ai:options': account,
  'ai:configure': account.extend({ settings }),
  'ai:suggest': request,
  'ai:locate': token.extend({
    copy: z.literal(true).optional(),
    edits: z.array(text.trim().min(1)).max(128).optional()
  }),
  'ai:release': token
}
export const languageOutputs = {
  'ai:brief': brief,
  'ai:terms': termView,
  'ai:read': z
    .array(z.strictObject({ blockId: text, original: text, translated: text, lang: text }))
    .max(256),
  'ai:options': settings,
  'ai:configure': settings,
  'ai:suggest': proposal,
  'ai:locate': proposal,
  'ai:release': z.strictObject({ released: z.boolean() })
}
export type LanguageCalls = {
  [K in keyof typeof languageInputs as K extends `ai:${infer N}` ? N : never]: (
    input: z.input<(typeof languageInputs)[K]>
  ) => Promise<
    import('../../docs/v1.4/contracts/mail-api').Result<z.output<(typeof languageOutputs)[K]>>
  >
}
