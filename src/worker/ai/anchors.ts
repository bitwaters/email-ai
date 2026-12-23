import type { DraftView } from '../../shared/writing.ts'
import type { Write } from '../../shared/language.ts'
import { cleanNode, type Node } from '../writing/projection.ts'
import { hash } from './gateway.ts'

// Positions use ProseMirror's UTF-16 offsets. Only text runs can be patched.
// A run retains its enclosing paragraph, link target and marks when moved.
type Run = { from: number; to: number; text: string; key: string }
function runs(d: DraftView) {
  const result: Run[] = []
  function walk(n: Node, pos: number, parent: string, index: number): number {
    if (n.type === 'text') {
      const text = n.text!
      if (text.trim())
        result.push({ from: pos, to: pos + text.length, text, key: hash([parent, index, n]) })
      return text.length
    }
    if (['image', 'hardBreak', 'horizontalRule'].includes(n.type)) return 1
    if (n.type === 'paragraph' && !n.content?.length)
      result.push({ from: pos + 1, to: pos + 1, text: '', key: hash(n) })
    const key = n.type === 'paragraph' || n.type === 'heading' ? hash(n) : ''
    let size = n.type === 'doc' ? 0 : 1
    for (const [i, c] of (n.content ?? []).entries()) size += walk(c, pos + size, key, i)
    return size + (n.type === 'doc' ? 0 : 1)
  }
  walk(cleanNode(d.editor.doc as Node), 0, '', 0)
  return result
}
export function locateRuns(base: DraftView, current: DraftView, r: Write) {
  if (
    current.accountId !== base.accountId ||
    current.id !== base.id ||
    hash([current.envelope, current.attachments]) !== hash([base.envelope, base.attachments])
  )
    throw Error('STALE')
  const all = runs(base),
    range = r.range
  let selected = range
    ? all.filter((b) => b.from < range.to && b.to > range.from)
    : all.filter((b) => b.text)
  if (!range && !selected.length) selected = all.slice(0, 1)
  if (!selected.length || selected.length > 128) throw Error('INPUT')
  if (!range && base.revision !== current.revision) throw Error('STALE')
  let match = selected
  if (range && base.revision !== current.revision) {
    const latest = runs(current)
    const starts = latest.flatMap((b, i) =>
      b.key === selected[0]!.key && selected.every((s, j) => latest[i + j]?.key === s.key) ? [i] : []
    )
    const prior = all.filter(
      (b, i) => b.key === selected[0]!.key && selected.every((s, j) => all[i + j]?.key === s.key)
    )
    if (starts.length !== 1 || prior.length !== 1) throw Error('STALE')
    match = latest.slice(starts[0], starts[0]! + selected.length)
  }
  return selected.map((b, i) => {
    const start = range ? Math.max(range.from - b.from, 0) : 0
    const end = range ? Math.min(range.to - b.from, b.text.length) : b.text.length
    const original = b.text.slice(start, end)
    if (!original.trim() && !['compose', 'reply', 'pointReply'].includes(r.task)) throw Error('INPUT')
    return { blockId: 'p' + (i + 1), from: match[i]!.from + start, to: match[i]!.from + end, original }
  })
}
