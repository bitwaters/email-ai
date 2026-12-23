import { z } from 'zod'
import { detail, reference } from './messages.ts'

export const openLink = z.strictObject({
  message: reference.extend({ revision: z.int().positive() }),
  linkId: z.uuid(),
  approvalId: z.uuid()
})
export const rendered = z.strictObject({
  detail: detail.extend({ renderTicket: z.uuid() }),
  html: z.string().max(3_000_000),
  parts: z
    .array(
      z.strictObject({ id: z.uuid(), mime: z.literal('image/png'), bytes: z.instanceof(Uint8Array) })
    )
    .max(32),
  links: z.array(z.strictObject({ id: z.uuid(), url: z.string().max(2048) })).max(100)
})
export type Rendered = z.infer<typeof rendered>

export function destination(value: string) {
  if (!/^https?:\/\//i.test(value) || value.length > 2048 || /[\s\\\p{C}]/u.test(value)) return null
  try {
    const url = new URL(value)
    if (url.username || url.password || !url.hostname || url.href.length > 2048) return null
    return url
  } catch {
    return null
  }
}

export const confirmLink = z.strictObject({
  purpose: z.literal('openLink'),
  target: z.uuid(),
  accountId: reference.shape.accountId,
  revision: z.int().positive()
})
