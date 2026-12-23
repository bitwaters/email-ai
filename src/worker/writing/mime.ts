import { createTransport } from 'nodemailer'
import { z } from 'zod'
import type { Node, Projection } from './projection.ts'

export function canonical(address: string) {
  const [local, domain] = z.email().parse(address.trim()).split('@')
  return local + '@' + domain!.toLowerCase()
}
export function targets(p: Projection) {
  const seen = new Set<string>()
  const result = []
  for (const role of ['to', 'cc', 'bcc'] as const) {
    for (const value of p.envelope[role]) {
      const address = canonical(value)
      if (seen.has(address)) throw Error('INPUT')
      seen.add(address)
      result.push({ address, role })
    }
  }
  if (!result.length) throw Error('INPUT')
  return result
}
const escape = (v: unknown) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
function render(n: Node): { html: string; text: string } {
  const a = n.attrs ?? {}
  const children = n.content?.map(render) ?? []
  let text = n.text ?? children.map((c) => c.text).join(n.type === 'tableRow' ? '\t' : '')
  let html = n.type === 'text' ? escape(text) : children.map((c) => c.html).join('')
  const wrap = (tag: string, attrs = '') => {
    html = '<' + tag + attrs + '>' + html + '</' + tag + '>'
  }
  const style = (entries: Record<string, unknown>) =>
    ' style="' +
    escape(
      Object.entries(entries)
        .filter(([, v]) => v)
        .map(([k, v]) => k + ':' + v)
        .join(';')
    ) +
    '"'
  switch (n.type) {
    case 'text':
    case 'doc':
      break
    case 'image':
      html =
        '<img src="' +
        escape(a.src) +
        '" alt="' +
        escape(a.alt) +
        '" width="' +
        escape(a.width ?? 480) +
        '" style="max-width:100%;height:auto">'
      text = '[' + (a.alt || '图片') + ']\n'
      break
    case 'hardBreak':
      html = '<br>'
      text = '\n'
      break
    case 'horizontalRule':
      html = '<hr>'
      text = '\n——\n'
      break
    case 'paragraph':
    case 'heading':
      if (!html) html = '<br>'
      wrap(
        n.type === 'paragraph' ? 'p' : 'h' + (a.level || 2),
        style({
          margin: '0 0 0.5em',
          'text-align': a.textAlign,
          'line-height': a.spacing,
          'padding-left': a.indent ? Number(a.indent) * 2 + 'em' : ''
        })
      )
      text += '\n'
      break
    case 'tableCell':
    case 'tableHeader':
      wrap(
        n.type === 'tableCell' ? 'td' : 'th',
        ' colspan="' +
          (a.colspan || 1) +
          '" rowspan="' +
          (a.rowspan || 1) +
          '"' +
          style({
            padding: '6px',
            background: a.bg,
            border: a.border ?? '1px solid #ccc',
            width: Array.isArray(a.colwidth) && a.colwidth[0] ? a.colwidth[0] + 'px' : ''
          })
      )
      text = text.trimEnd()
      break
    case 'tableRow':
      wrap('tr')
      text += '\n'
      break
    case 'table':
      wrap('table', style({ 'border-collapse': 'collapse' }))
      break
    case 'blockquote':
      wrap('blockquote')
      text = text.replace(/^/gm, '> ') + '\n'
      break
    case 'listItem':
      wrap('li')
      break
    case 'bulletList':
    case 'orderedList': {
      const ordered = n.type === 'orderedList'
      wrap(ordered ? 'ol' : 'ul', ordered ? ' start="' + (a.start || 1) + '"' : '')
      text = children
        .map(
          (c, i) => (ordered ? String(Number(a.start || 1) + i) + '. ' : '• ') + c.text.trimEnd() + '\n'
        )
        .join('')
      break
    }
    default:
      throw Error('INPUT')
  }
  for (const mark of n.marks ?? []) {
    const v = mark.attrs ?? {}
    if (mark.type === 'link') {
      wrap('a', ' href="' + escape(v.href) + '"')
      if (text !== v.href) text += ' <' + v.href + '>'
    } else if (mark.type === 'textStyle' || mark.type === 'highlight')
      wrap(
        'span',
        style(
          mark.type === 'highlight'
            ? { 'background-color': v.color || 'yellow' }
            : {
                'background-color': v.backgroundColor,
                color: v.color,
                'font-family': v.fontFamily,
                'font-size': v.fontSize,
                'line-height': v.lineHeight
              }
        )
      )
    else
      wrap(
        ({ bold: 'strong', italic: 'em', underline: 'u', strike: 's' } as Record<string, string>)[
          mark.type
        ]!
      )
  }
  return { html, text }
}
export function visible(p: Projection) {
  const body = render(p.doc)
  const lines = (s: string) => escape(s).replace(/\r?\n/g, '<br>')
  const html =
    '<div style="font-family:' +
    escape(p.font) +
    ';font-size:' +
    escape(p.size) +
    ';line-height:1.5;overflow-wrap:anywhere">' +
    body.html +
    (p.signature ? '<div><br>' + lines(p.signature) + '</div>' : '') +
    (p.quote ? '<blockquote>' + lines(p.quote) + '</blockquote>' : '') +
    '</div>'
  return {
    text:
      [body.text.trimEnd(), p.signature, p.quote && p.quote.replace(/^/gm, '> ')]
        .filter(Boolean)
        .join('\n\n') || ' ',
    html
  }
}
export async function mime(p: Projection, messageId: string, date: number) {
  const all = targets(p)
  const transport = createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows',
    disableFileAccess: true,
    disableUrlAccess: true
  })
  const info = await transport.sendMail({
    from: canonical(p.envelope.identityId),
    to: all.filter((a) => a.role === 'to').map((a) => a.address),
    cc: all.filter((a) => a.role === 'cc').map((a) => a.address),
    subject: p.envelope.subject,
    date: new Date(date),
    messageId,
    inReplyTo: p.inReplyTo,
    references: p.references,
    ...visible(p),
    attachments: p.files.map((f) => ({
      filename: f.name,
      contentType: f.mime,
      content: Buffer.from(f.data, 'base64'),
      ...(f.inline ? { cid: f.id + '@relay.local', contentDisposition: 'inline' as const } : {})
    }))
  })
  if (!Buffer.isBuffer(info.message)) throw Error('STORAGE')
  return info.message
}
