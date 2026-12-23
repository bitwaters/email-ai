import { fromBufferPromise } from 'yauzl'
import { z } from 'zod'
export const extraction = z.strictObject({
  status: z.enum(['已索引', '疑似扫描件', '已加密', '超限', '解析失败', '无可提取文本', '已隔离']),
  blocks: z
    .array(z.strictObject({ locator: z.string().max(256), text: z.string().max(65536) }))
    .max(5000)
})
export type Extraction = z.output<typeof extraction>
export const failure = (status: Extraction['status'] = '解析失败'): Extraction => ({
  status,
  blocks: []
})
export async function extract(name: string, bytes: Buffer): Promise<Extraction> {
  const blocks: Extraction['blocks'] = []
  let length = 0
  function add(locator: string, text: string) {
    text = text.trim()
    if (!text) return
    if (
      locator.length > 256 ||
      text.length > 65536 ||
      blocks.length >= 5000 ||
      (length += text.length) > 500000
    )
      throw Error('LIMIT')
    blocks.push({ locator, text })
  }
  try {
    if (/\.pdf$/i.test(name)) {
      const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
      const job = getDocument({
        data: Uint8Array.from(bytes),
        disableFontFace: true,
        useWorkerFetch: false,
        useSystemFonts: false,
        isOffscreenCanvasSupported: false,
        isImageDecoderSupported: false,
        stopAtErrors: true,
        verbosity: 0
      })
      try {
        const doc = await job.promise
        if (doc.numPages > 300) throw Error('LIMIT')
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i)
          const content = await page.getTextContent()
          add('第 ' + i + ' 页', content.items.map((item) => ('str' in item ? item.str : '')).join(' '))
          page.cleanup()
        }
      } finally {
        await job.destroy()
      }
      if (!blocks.length) return failure('疑似扫描件')
    } else {
      const file = await fromBufferPromise(bytes, { lazyEntries: true, strictFileNames: true })
      const xml = new Map<string, string>()
      let total = 0
      try {
        for await (const entry of file.eachEntry()) {
          if (
            !/^(word\/document.xml|xl\/(workbook.xml|_rels\/workbook.xml.rels|sharedStrings.xml|worksheets\/sheet\d+.xml))$/.test(
              entry.fileName
            )
          )
            continue
          if (entry.uncompressedSize > 2e6 || (total += entry.uncompressedSize) > 5e6)
            throw Error('LIMIT')
          const stream = await file.openReadStreamPromise(entry)
          const parts: Buffer[] = []
          for await (const part of stream) parts.push(part)
          const src = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))
          if (/<!DOCTYPE|<!ENTITY/i.test(src) || xml.has(entry.fileName)) throw Error()
          xml.set(entry.fileName, src)
        }
      } finally {
        file.close()
      }
      const { JSDOM } = await import('jsdom')
      const parse = (key: string) => {
        const body = xml.get(key)
        if (!body) throw Error()
        return new JSDOM(body, { contentType: 'application/xml' }).window.document
      }
      const tags = (d: Document | Element, n: string) => Array.from(d.getElementsByTagNameNS('*', n))
      const text = (el: Element) =>
        tags(el, 't')
          .map((t) => t.textContent)
          .join('')
      if (/\.docx$/i.test(name)) {
        tags(parse('word/document.xml'), 'p').forEach((p, i) => add('第 ' + (i + 1) + ' 段', text(p)))
      } else {
        const strings = xml.has('xl/sharedStrings.xml')
          ? tags(parse('xl/sharedStrings.xml'), 'si').map(text)
          : []
        const rels = tags(parse('xl/_rels/workbook.xml.rels'), 'Relationship')
        const sheets = tags(parse('xl/workbook.xml'), 'sheet')
        if (!sheets.length) throw Error()
        for (const sheet of sheets) {
          const r = rels.find((el) => el.getAttribute('Id') === sheet.getAttribute('r:id'))
          const target = r?.getAttribute('Target')
          if (!target || r?.getAttribute('TargetMode') === 'External') throw Error()
          const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target
          if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(path)) throw Error()
          for (const cell of tags(parse(path), 'c')) {
            const ref = cell.getAttribute('r')
            if (!ref || !/^([A-Z]{1,3})\d+$/.test(ref)) throw Error()
            const type = cell.getAttribute('t')
            const value = tags(cell, 'v')[0]?.textContent ?? ''
            const t = type === 's' ? strings[Number(value)] : type === 'inlineStr' ? text(cell) : value
            if (t == null) throw Error()
            add((sheet.getAttribute('name') || '工作表') + '!' + ref, t)
          }
        }
      }
    }
    return { status: blocks.length ? '已索引' : '无可提取文本', blocks }
  } catch (e) {
    return failure(
      e instanceof Error && e.name === 'PasswordException'
        ? '已加密'
        : e instanceof Error && e.message === 'LIMIT'
          ? '超限'
          : '解析失败'
    )
  }
}
