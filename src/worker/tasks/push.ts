import { createServer, request } from 'node:http'
import { hash, type DB } from '../ai/gateway.ts'
import { policy, source, requireAllowed, sensitive } from '../ai/access.ts'
import { board, destination, group } from './board.ts'
import { day } from './time.ts'
import type { Task, Preview } from '../../shared/tasks.ts'

// No address is supplied by the renderer. The receiver accepts only a POST on this process's loopback port.
export function localReceiver(observe?: (path: string, content: string) => void) {
  let url = ''
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !/^\/(desk|phone)$/.test(req.url ?? '')) {
      res.writeHead(404).end()
      return
    }
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > 1024) req.destroy()
    })
    req.on('end', () => {
      observe?.(req.url!, body)
      res.writeHead(204).end()
    })
  })
  server.unref()
  return {
    async address() {
      if (!url) {
        await new Promise<void>((ok, no) => {
          server.once('error', no)
          server.listen(0, '127.0.0.1', () => {
            server.off('error', no)
            ok()
          })
        })
        const a = server.address()
        requireAllowed(a && typeof a === 'object')
        url = 'http://127.0.0.1:' + a.port
      }
      return url
    },
    send(target: string, content: string) {
      requireAllowed(url && [url + '/desk', url + '/phone'].includes(target))
      return new Promise<number>((ok, no) => {
        const req = request(
          target,
          { method: 'POST', agent: false, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
          (res) => {
            res.resume()
            ok(res.statusCode ?? 500)
          }
        )
        req.on('error', no)
        req.setTimeout(1500, () => req.destroy(Error('NETWORK')))
        req.end(content)
      })
    },
    close() {
      if (server.listening) server.close()
    }
  }
}
function disclosure(db: DB, item: Task) {
  const a = item.accountId,
    auth = policy(db, a)
  if (
    !auth.active ||
    !auth.config.enabled ||
    !auth.config.analysis ||
    !item.evidence.length ||
    sensitive.test(item.title)
  )
    return
  const restrictions = [...auth.global, ...auth.config.restrictions]
  if (restrictions.some((r) => ['service', 'purpose'].includes(r.kind))) return
  const refs = []
  try {
    for (const e of item.evidence) {
      if (e.kind !== 'message') return
      const m = source(db, a, e.source.id, e.source.revision, auth, false)
      if (!m.clean_text.includes(e.quote)) return
      const files = db
        .prepare(
          'SELECT id,state,filename,extraction_json,blob_id FROM attachments WHERE account_id=? AND message_id=?'
        )
        .all(a, e.source.id) as { id: string; state: string }[]
      if (
        files.some(
          (f) => f.state !== 'available' || restrictions.some((r) => r.kind === 'part' && r.id === f.id)
        ) ||
        sensitive.test(JSON.stringify(files))
      )
        return
      refs.push([m, files])
    }
  } catch {
    return
  }
  return hash([auth.stamp, auth.config, refs, item])
}
export function pushService(
  db: DB,
  sink: Pick<ReturnType<typeof localReceiver>, 'address' | 'send'> = localReceiver(),
  clock = Date.now
) {
  let plan: { preview: Preview; stamp: string; base: string } | undefined
  function filtered(base: string) {
    const now = clock(),
      target = destination(db)
    requireAllowed(target.target !== 'disabled')
    const b = board(db, now)
    const stamps: string[] = []
    const items = b.items.filter((v) => {
      if (
        v.history ||
        v.needsReview ||
        v.status === 'done' ||
        !b.preferences.some((p) => p.accountId === v.accountId && p.disclose)
      )
        return false
      const stamp = disclosure(db, v)
      if (stamp) stamps.push(stamp)
      return !!stamp
    })
    requireAllowed(items.length)
    const { counts } = group(items, now)
    requireAllowed(counts.pending || counts.follow)
    const targetLabel = base + '/' + target.target
    const redactedContent =
      '往来 · ' +
      b.localDay +
      '　待处理 ' +
      counts.pending +
      '　今日截止 ' +
      counts.today +
      '　逾期 ' +
      counts.late +
      '　应跟进 ' +
      counts.follow
    return {
      stamp: hash([target, targetLabel, b.localDay, b.preferences, stamps, counts, redactedContent]),
      counts,
      redactedContent,
      targetLabel
    }
  }
  async function preview(previewId: string, localDay: string) {
    plan = undefined
    requireAllowed(destination(db).target !== 'disabled' && day(clock()) === localDay)
    const base = await sink.address()
    const { stamp, ...data } = filtered(base)
    const preview = { previewId, ...data, expiresAt: clock() + 60000 }
    plan = { preview, stamp, base }
    return preview
  }
  function cancel(id: string) {
    if (plan?.preview.previewId !== id) return false
    plan = undefined
    return true
  }
  async function send(id: string, confirmed: boolean) {
    const bound = plan
    requireAllowed(bound && bound.preview.previewId === id)
    plan = undefined
    requireAllowed(confirmed)
    await new Promise<void>((resolve) => setImmediate(resolve))
    for (let n = 0; n < 2; n++) {
      requireAllowed(clock() < bound.preview.expiresAt && filtered(bound.base).stamp === bound.stamp)
      const response = await sink
        .send(bound.preview.targetLabel, bound.preview.redactedContent)
        .catch(() => 0)
      if (response >= 200 && response < 300) return true
      if (response !== 503) break
    }
    throw Error('NETWORK')
  }
  return { preview, cancel, send }
}
