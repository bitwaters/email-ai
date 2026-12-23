import { validLink } from '../../shared/format.ts'
import type { DraftView } from '../../shared/writing.ts'
import { parts, readPart, describe } from './parts.ts'
import type Database from 'better-sqlite3'
import type { Vault } from '../storage/database.ts'
export type Node = {
  type: string
  attrs?: Record<string, string | number | number[]>
  content?: Node[]
  text?: string
  marks?: Node[]
}
const tags = new Set(
  'doc paragraph heading blockquote bulletList orderedList listItem table tableRow tableHeader tableCell horizontalRule hardBreak image text'.split(
    ' '
  )
)
const styles = new Set('bold italic underline strike highlight textStyle link'.split(' '))
const fields: Record<string, string[]> = {
  paragraph: ['textAlign', 'indent', 'spacing'],
  heading: ['textAlign', 'indent', 'spacing', 'level'],
  image: ['src', 'width', 'alt'],
  orderedList: ['start'],
  tableCell: ['colspan', 'rowspan', 'colwidth', 'bg', 'border'],
  tableHeader: ['colspan', 'rowspan', 'colwidth', 'bg', 'border'],
  textStyle: ['fontSize', 'fontFamily', 'color', 'backgroundColor', 'lineHeight'],
  highlight: ['color'],
  link: ['href']
}
function allowed(k: string, v: unknown) {
  if (k === 'colwidth')
    return (
      Array.isArray(v) &&
      v.length <= 100 &&
      v.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 3000)
    )
  if (k === 'href') return typeof v === 'string' && validLink(v)
  if (k === 'src') return typeof v === 'string' && /^cid:[a-f0-9-]{36}@relay.local$/.test(v)
  if (k === 'alt') return typeof v === 'string' && v.length <= 255
  if (k === 'textAlign') return ['left', 'right', 'center', 'justify'].includes(String(v))
  if (k === 'border') return /^(none|[12]px solid #[0-9a-f]{6})$/i.test(String(v))
  if (k === 'fontSize') return /^(?:[1-9]\d?)(?:\.\d+)?(?:pt|px)$/.test(String(v))
  if (k === 'fontFamily') return /^[\p{L}\p{N} '"-]{1,60}$/u.test(String(v))
  if (k === 'lineHeight' || k === 'spacing') return /^(1(\.\d+)?|2)$/.test(String(v))
  if (['bg', 'color', 'backgroundColor'].includes(k))
    return /^(#[\da-f]{3,8}|rgba?\([\d., %]+\)|[a-z]{1,20})$/i.test(String(v))
  return (
    typeof v === 'number' &&
    Number.isInteger(v) &&
    v >= 0 &&
    v <= (k === 'level' ? 3 : k === 'width' ? 2000 : k === 'indent' ? 8 : 100)
  )
}
export function cleanNode(n: Node, depth = 0, mark = false): Node {
  if (depth > 40 || !n || !(mark ? styles : tags).has(n.type)) throw Error('INPUT')
  const out: Node = { type: n.type }
  if (n.type === 'text') {
    if (typeof n.text !== 'string') throw Error('INPUT')
    out.text = n.text
  }
  for (const k of fields[n.type] ?? []) {
    const v = n.attrs?.[k]
    if (
      v != null &&
      allowed(k, v) &&
      (typeof v === 'string' || typeof v === 'number' || k === 'colwidth')
    )
      (out.attrs ??= {})[k] = v
  }
  if ((n.type === 'link' && !out.attrs?.href) || (n.type === 'image' && !out.attrs?.src))
    throw Error('INPUT')
  if (n.content?.length && !mark && n.type !== 'text')
    out.content = n.content.map((c) => cleanNode(c, depth + 1))
  if (n.marks?.length && !mark) out.marks = n.marks.map((m) => cleanNode(m, depth + 1, true))
  return out
}
export function requireSafeSource(db: Database.Database, d: DraftView) {
  if (
    d.source &&
    db
      .prepare(
        "SELECT 1 FROM messages WHERE account_id=? AND id=? AND json_extract(policy_json,'$.review')='quarantine'"
      )
      .get(d.accountId, d.source.id)
  )
    throw Error('POLICY')
}
export async function project(db: Database.Database, vault: Vault, d: DraftView) {
  requireSafeSource(db, d)
  const { font, size, doc, signature, includeQuote, quote } = d.editor
  const e = d.envelope
  const envelope = {
    identityId: e.identityId,
    subject: e.subject,
    to: e.to.map((a) => a.address),
    cc: e.cc.map((a) => a.address),
    bcc: e.bcc.map((a) => a.address)
  }
  const files = []
  for (const p of parts(db, d)) {
    const bytes = await readPart(db, vault, d.accountId, p)
    files.push({ ...describe(p), data: bytes.toString('base64') })
  }
  requireSafeSource(db, d)
  return {
    envelope,
    doc: cleanNode(doc as Node),
    font,
    size,
    signature,
    quote: includeQuote ? quote : '',
    inReplyTo: d.original?.inReplyTo,
    references: d.original?.references ?? [],
    files
  }
}
export type Projection = Awaited<ReturnType<typeof project>>
