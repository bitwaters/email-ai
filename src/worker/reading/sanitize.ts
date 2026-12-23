import { randomUUID } from 'node:crypto'
import { JSDOM, VirtualConsole } from 'jsdom'
import createDOMPurify from 'dompurify'
import { destination, type Rendered } from '../../shared/reading.ts'
import type { Detail, Ref } from '../../shared/messages.ts'

type Inline = Ref & { partId: string; cid: string; mime: string; bytes: Buffer }
const dom = new JSDOM('', { virtualConsole: new VirtualConsole() })
const purify = createDOMPurify(dom.window)
const safeTags = [
  'p',
  'div',
  'br',
  'span',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'h1',
  'h2',
  'h3',
  'h4',
  'hr',
  'ul',
  'ol',
  'li',
  'pre',
  'code',
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'a',
  'img',
  'sub',
  'sup'
]
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
function isSmallPng(part: Inline) {
  const { bytes } = part
  if (
    part.mime !== 'image/png' ||
    bytes.length < 33 ||
    bytes.length > 4 * 1024 * 1024 ||
    !bytes.subarray(0, png.length).equals(png)
  )
    return false
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 12000000
}
export function sanitize(detail: Detail, source: string, inline: Inline[]): Rendered {
  const ticket = randomUUID()
  const links: Rendered['links'] = []
  const parts: Rendered['parts'] = []
  const warnings = [...detail.warnings]
  const blocks = detail.blocks.filter((b) => !b.blockId.startsWith('link:'))
  const safe = purify.sanitize(
    source.length <= 1_000_000 ? source : '<p>正文过大，请使用纯文本阅读。</p>',
    {
      ALLOWED_TAGS: safeTags,
      ALLOWED_ATTR: ['href', 'src', 'alt', 'colspan', 'rowspan', 'dir'],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      RETURN_DOM_FRAGMENT: true,
      FORBID_CONTENTS: [
        'script',
        'style',
        'iframe',
        'template',
        'svg',
        'math',
        'object',
        'form',
        'noscript'
      ]
    }
  )
  if (!safe) throw Error('SANITIZE')
  let blockedImages = 0
  let total = 0
  for (const node of safe.querySelectorAll('*')) {
    const src = node.getAttribute('src') ?? ''
    const href = node.getAttribute('href') ?? ''
    node.removeAttribute('src')
    node.removeAttribute('href')
    if (node.tagName === 'IMG') {
      const cid = /^cid:([^<>\s]+)$/i.exec(src)?.[1]
      const matches = cid
        ? inline.filter(
            (part) => part.accountId === detail.accountId && part.id === detail.id && part.cid === cid
          )
        : []
      const match = matches.length === 1 ? matches[0] : undefined
      if (
        !match ||
        !isSmallPng(match) ||
        parts.length >= 32 ||
        total + match.bytes.length > 8 * 1024 * 1024
      ) {
        node.replaceWith(dom.window.document.createTextNode(node.getAttribute('alt') || '[图片已阻止]'))
        blockedImages++
        continue
      }
      const id = randomUUID()
      total += match.bytes.length
      parts.push({ id, mime: 'image/png', bytes: Uint8Array.from(match.bytes) })
      node.setAttribute('src', 'relay-view://mail/' + ticket + '/' + id)
    }
    if (node.tagName === 'A') {
      const target = destination(href)
      const label = (node.textContent || '链接')
        .replace(/[\p{C}\s]+/gu, ' ')
        .trim()
        .slice(0, 128)
      if (target && links.length < 100) {
        const id = randomUUID()
        const displayed = destination(label)
        if (displayed && displayed.hostname !== target.hostname)
          warnings.push('链接显示的域名与实际目标不同，请核实')
        links.push({ id, url: target.href })
        blocks.push({ blockId: 'link:' + id, text: label + ' → ' + target.hostname })
        node.replaceWith(dom.window.document.createTextNode(label + ' [' + links.length + ']'))
      } else node.replaceWith(dom.window.document.createTextNode(label))
    }
  }
  if (blockedImages) warnings.push('已阻止 ' + blockedImages + ' 张外部或未经验证的图片')
  const container = dom.window.document.createElement('main')
  container.append(safe)
  return {
    detail: { ...detail, renderTicket: ticket, blocks, warnings: [...new Set(warnings)] },
    html: container.innerHTML,
    parts,
    links
  }
}
