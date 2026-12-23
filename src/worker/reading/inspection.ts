import { extract, failure } from './extract.ts'
import { parentPort, workerData } from 'node:worker_threads'
import { fromBufferPromise } from 'yauzl'
import { crc32 } from 'node:zlib'
import { limits, type Finding } from '../../shared/attachments.ts'

const unsafe =
  /\.(exe|msi|dll|scr|cmd|bat|com|hta|vbs|js|ps1|lnk|reg|url|desktop|sh|app|jar|html?|svg|iso|dmg|pkg)(?:\.|$)/i
const macro = /\.(?:docm|dotm|xlsm|xltm|xlam|pptm|ppam)$|(?:^|\/)vbaProject\.bin$/i
const zip = (b: Buffer) =>
  b[0] === 80 && b[1] === 75 && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6))
function executable(b: Buffer) {
  return (
    b.subarray(0, 2).toString() === 'MZ' ||
    b.subarray(0, 4).toString() === '\x7fELF' ||
    b.subarray(0, 2).toString() === '#!'
  )
}
type Budget = { count: number; total: number }
async function archive(
  bytes: Buffer,
  depth: number,
  budget: Budget,
  expected?: string
): Promise<Finding> {
  if (depth > limits.depth) return 'limit'
  const file = await fromBufferPromise(bytes, {
    lazyEntries: true,
    strictFileNames: true,
    validateEntrySizes: true
  })
  let office = false
  try {
    if (file.entryCount + budget.count > limits.entries) return 'limit'
    for await (const entry of file.eachEntry()) {
      if (
        ++budget.count > limits.entries ||
        entry.uncompressedSize > limits.file ||
        (budget.total += entry.uncompressedSize) > limits.total
      )
        return 'limit'
      const name = entry.fileName.normalize('NFKC')
      if (
        entry.isEncrypted() ||
        !entry.canDecodeFileData() ||
        ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
      )
        return 'archive'
      if (macro.test(name)) return 'macro'
      if (unsafe.test(name) || /[\p{C}]/u.test(name)) return 'dangerous'
      if (name.endsWith('/')) continue
      if (name === expected) office = true
      const stream = await file.openReadStreamPromise(entry)
      const chunks: Buffer[] = []
      let length = 0
      for await (const chunk of stream) {
        length += chunk.length
        if (length > entry.uncompressedSize || length > limits.file) {
          stream.destroy()
          return 'limit'
        }
        chunks.push(chunk)
      }
      const data = Buffer.concat(chunks)
      if (length !== entry.uncompressedSize || crc32(data) !== entry.crc32) return 'archive'
      if (executable(data)) return 'dangerous'
      if (zip(data)) {
        const child = await archive(data, depth + 1, budget)
        if (child !== 'save') return child
      }
    }
    return expected && !office ? 'disguised' : 'save'
  } finally {
    file.close()
  }
}
export async function examine(name: string, mime: string, bytes: Buffer): Promise<Finding> {
  if (bytes.length > limits.file) return 'limit'
  name = name.normalize('NFKC')
  if (unsafe.test(name) || /[\p{C}/\\]|[. ]$/u.test(name) || executable(bytes)) return 'dangerous'
  if (macro.test(name)) return 'macro'
  const ext = name.toLowerCase().split('.').at(-1)!
  if (/\.(pdf|docx?|xlsx?|png|jpe?g|txt|zip)\.\w+$/i.test(name)) return 'disguised'
  if (bytes.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') return 'archive'
  const type = mime.toLowerCase().split(';')[0]?.trim()
  if (zip(bytes)) {
    const office: Record<string, string> = {
      docx: 'word/document.xml',
      xlsx: 'xl/workbook.xml',
      pptx: 'ppt/presentation.xml'
    }
    if (ext !== 'zip' && !Object.hasOwn(office, ext)) return 'disguised'
    try {
      return await archive(bytes, 1, { count: 0, total: 0 }, office[ext])
    } catch {
      return 'archive'
    }
  }
  const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  if (png && (bytes.length < 33 || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 12000000))
    return 'limit'
  const recognized = png
    ? 'png'
    : bytes.subarray(0, 5).toString() === '%PDF-'
      ? 'pdf'
      : bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
        ? 'jpg'
        : null
  if (recognized) {
    const expected = { png: 'image/png', pdf: 'application/pdf', jpg: 'image/jpeg' }[recognized]
    return (ext === recognized || (ext === 'jpeg' && recognized === 'jpg')) &&
      (!type || type === expected || type === 'application/octet-stream')
      ? 'save'
      : 'disguised'
  }
  if (['pdf', 'png', 'jpg', 'jpeg', 'xlsx', 'docx', 'pptx', 'zip'].includes(ext)) return 'disguised'
  if (ext === 'txt') {
    if (type !== 'text/plain' || bytes.includes(0)) return 'disguised'
    if (bytes.length > limits.preview) return 'save'
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      return 'text'
    } catch {
      return 'disguised'
    }
  }
  return 'unknown'
}
if (parentPort && workerData) {
  const { name, mime, bytes } = workerData
  const content = Buffer.from(bytes)
  void examine(name, mime, content)
    .then(async (value) => {
      if (!workerData.extract) return value
      if (value === 'save') return extract(name, content)
      if (
        content.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1' &&
        content.includes(Buffer.from('EncryptedPackage', 'utf16le'))
      )
        return failure('已加密')
      return failure(
        value === 'limit' ? '超限' : ['dangerous', 'macro'].includes(value) ? '已隔离' : '解析失败'
      )
    })
    .then((value) => parentPort?.postMessage(value))
    .catch(() => parentPort?.postMessage('interrupted'))
}
