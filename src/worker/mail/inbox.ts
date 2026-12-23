import { categories } from './categories.ts'
import { relocationService, type MoveFault } from './relocation.ts'
import { retentionStore, type DownloadOptions } from '../storage/retention.ts'
import type { Ref } from '../../shared/messages.ts'
import { simulatedProvider, movementProof } from './device.ts'
import { flagService } from './flags.ts'
import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { accountReader } from './runner.ts'
import { synchronizer, SyncFault, pollInterval } from './sync.ts'
import { simulatedSource, type SimAccount, type SimFolder } from './sample-mail.ts'
import { fail, type Operation, type Response } from '../../shared/accounts.ts'
import type { z } from 'zod'
import type { listQuery, syncState } from '../../shared/inbox.ts'

type Status = z.infer<typeof syncState>
type Targeted = Extract<
  Operation,
  { kind: 'messages:change' | 'sync:run' | 'sync:status' | 'messages:list' }
>
const date = (time: number) => new Date(time).toLocaleDateString('zh-CN')
export type SimulationOptions = DownloadOptions & {
  provider?: ReturnType<typeof simulatedProvider>
  moveFault?: MoveFault
  gap?: boolean
  expired?: string
  afterRecent?: (accountId: string) => Promise<void>
}
const folders = (db: Database.Database, id: string) =>
  db
    .prepare(
      `SELECT id,name,purpose FROM folders WHERE account_id=? ORDER BY CASE purpose WHEN 'inbox' THEN 0 WHEN 'sent' THEN 1 WHEN 'drafts' THEN 2 ELSE 3 END`
    )
    .all(id) as SimFolder[]
export type Summary = {
  account_id: string
  id: string
  revision: number
  subject: string
  sender: string
  headers_json: string
  received_at: number
  unread: number
  starred: number
  files: number
}
export const messageProjection = `SELECT m.account_id,m.id,m.revision,m.subject,m.sender,m.headers_json,m.received_at,
 EXISTS(SELECT 1 FROM message_locations l WHERE l.account_id=m.account_id AND l.message_id=m.id AND l.active=1 AND json_extract(l.flags_json,'$.seen')=0) AS unread,
 EXISTS(SELECT 1 FROM message_locations l WHERE l.account_id=m.account_id AND l.message_id=m.id AND l.active=1 AND json_extract(l.flags_json,'$.starred')=1) AS starred,
 (SELECT count(*) FROM attachments a WHERE a.account_id=m.account_id AND a.message_id=m.id AND a.kind='attachment') AS files
 FROM messages m WHERE `
export const summary = (r: Summary) => ({
  accountId: r.account_id,
  id: r.id,
  revision: r.revision,
  subject: r.subject,
  from: { address: r.sender, label: JSON.parse(r.headers_json).fromName },
  unread: !!r.unread,
  flagged: !!r.starred,
  attachmentCount: r.files,
  time: r.received_at
})
export function listMessages(
  db: Database.Database,
  query: z.infer<typeof listQuery>,
  incomplete: boolean
) {
  const where = [query.archived ? 'm.local_archived=1' : 'm.local_archived=0']
  const params: (number | string)[] = []
  if (query.accountIds) {
    where.push('m.account_id IN (' + query.accountIds.map(() => '?').join(',') + ')')
    params.push(...query.accountIds)
  }
  if (!query.archived) {
    const key = query.folderId ?? 'inbox'
    where.push(`EXISTS(SELECT 1 FROM message_locations l JOIN folders f ON f.account_id=l.account_id AND f.id=l.folder_id
   WHERE l.account_id=m.account_id AND l.message_id=m.id AND l.active=1 AND (f.id=? OR f.purpose=?))`)
    params.push(key, key)
  }
  if (query.category) {
    const rule = categories(db).data.categories.find((r) => r.id === query.category)
    if (!rule) return fail('INPUT')
    where.push(
      `instr(lower(m.subject||char(10)||m.sender||char(10)||coalesce(json_extract(m.headers_json,'$.fromName'),'')||char(10)||coalesce(m.plain,'')),lower(?))>0`
    )
    params.push(rule.contains)
  }
  if (query.unread) where.push('unread=1')
  if (query.starred) where.push('starred=1')
  if (query.cursor) {
    const parts = query.cursor.split(':')
    if (parts.length !== 3 || !parts[0] || !/^\d{1,15}$/.test(parts[0])) return fail('INPUT')
    where.push('(m.received_at,m.account_id,m.id)<(?,?,?)')
    params.push(+parts[0], parts[1]!, parts[2]!)
  }
  const limit = query.limit ?? 80
  const rows = db
    .prepare(
      messageProjection +
        where.join(' AND ') +
        ' ORDER BY m.received_at DESC,m.account_id DESC,m.id DESC LIMIT ?'
    )
    .all(...params, limit + 1) as Summary[]
  const items = rows.slice(0, limit).map(summary)
  const last = items.at(-1)
  return {
    ok: true as const,
    value: {
      items,
      incomplete,
      ...(last && rows.length > limit ? { next: [last.time, last.accountId, last.id].join(':') } : {})
    }
  }
}

export function inboxService(
  db: Database.Database,
  notify: (accountId: string, state: string) => void,
  options: SimulationOptions = {}
) {
  const provider = options.provider ?? simulatedProvider(db)
  const downloads = retentionStore(db, provider, options)
  const moves = movementProof(db)
  const sync = synchronizer(db, moves.previous)
  const change = flagService(db, provider)
  const relocate = relocationService(db, provider, options.moveFault)
  const readers = new Map<string, ReturnType<typeof accountReader>>()
  const statuses = new Map<string, Status>()
  const paused = new Set<string>()
  const restart = new Set<string>()
  const gaps = new Set<string>()
  let online = true
  let sleeping = false
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const accounts = () =>
    db
      .prepare('SELECT id,address,provider,created_at,storage,retention,disconnected FROM accounts')
      .all() as SimAccount[]
  function update(id: string, patch: Partial<Status>) {
    const value = {
      accountId: id,
      state: 'pending',
      failed: 0,
      covered: ['尚未下载'],
      ...statuses.get(id),
      ...patch
    }
    statuses.set(id, value)
    notify(id, value.state)
  }
  const problems =
    db.prepare(`SELECT f.name,s.remote_id FROM sync_failures s JOIN sync_checkpoints c USING(account_id,folder_id,generation)
 JOIN folders f ON f.id=s.folder_id AND f.account_id=s.account_id WHERE s.account_id=?`)
  function start(account: SimAccount) {
    const { id } = account
    if (account.disconnected || paused.has(id) || sleeping || !online) return
    if (readers.has(id)) return
    clearTimeout(timers.get(id))
    const reader = accountReader(async (signal) => {
      const { data: source, removed } = provider.snapshot(account)
      const entries = source.get('inbox')!
      const recent = new Set(
        entries.filter((r) => r.mail.receivedAt >= Date.now() - 30 * 86400000).map((r) => r.uid)
      )
      const oldest = Math.min(Date.now(), ...entries.map((e) => e.mail.receivedAt))
      const plan = folders(db, id)
      moves.load(id, plan, source)
      const inbox = plan.find((f) => f.purpose === 'inbox')
      if (!inbox) throw new SyncFault('INCOMPLETE')
      if (options.expired === id) throw new SyncFault('AUTH')
      let complete = true
      const batch = async (folder: SimFolder) => {
        const records = source.get(folder.purpose ?? folder.name) ?? []
        const main = folder.id === inbox.id
        const peer = simulatedSource(records, { fail: main && gaps.has(id) ? 1 : undefined })
        const result = await sync.imap({ accountId: id, folderId: folder.id }, peer, {
          signal,
          full: true,
          recent: main ? recent : undefined,
          arrivals: main
            ? (highest) => {
                const arrived = (provider.snapshot(account).data.get('inbox') ?? [])
                  .filter((r) => r.uid > highest)
                  .sort((a, b) => a.uid - b.uid)
                  .slice(0, 250)
                records.push(...arrived)
                return arrived.map((r) => r.uid).reverse()
              }
            : undefined,
          progress: async (remaining, recentLeft, holes) => {
            if (!main || signal.aborted || status(id).lastChecked) return
            if (remaining) {
              update(id, {
                state: 'backfill',
                covered: [
                  recentLeft || holes ? '近 30 天仍有尚未下载的邮件' : '近 30 天已下载',
                  '更早邮件尚未下载 ' + (remaining - recentLeft) + ' 封，最早 ' + date(oldest)
                ]
              })
              if (!recentLeft) await options.afterRecent?.(id)
              await setImmediate()
            }
          }
        })
        if (!result.complete) complete = false
      }
      // Do not let a historical folder block the current inbox or Sent.
      await Promise.all([
        batch(inbox),
        ...plan.filter((f) => f.purpose === 'sent' || f.purpose === 'drafts').map(batch)
      ])
      for (const f of plan) {
        if (signal.aborted) throw new SyncFault('SUSPENDED')
        if (f.id !== inbox.id && f.purpose !== 'sent' && f.purpose !== 'drafts') await batch(f)
      }
      if (signal.aborted) throw new SyncFault('SUSPENDED')
      if (complete) {
        moves.finish(id)
        downloads.remove(account, removed)
        change.reconcile(account)
        if (relocate.reconcile(account)) {
          restart.add(id)
          return { complete: false }
        }
      }
      let fault = ''
      try {
        await downloads.background(account, signal)
      } catch (e) {
        fault =
          (e instanceof Error && e.message === 'SPACE') || (e as NodeJS.ErrnoException).code === 'ENOSPC'
            ? '磁盘空间不足，下载已暂停'
            : '附件或原件尚未下载，请重试'
        complete = false
      }
      if (signal.aborted) throw new SyncFault('SUSPENDED')
      const failed = problems.all(id) as { name: string; remote_id: string }[]
      const covered = [date(oldest) + ' 至今 · ' + (failed.length ? '部分正文已下载' : '正文已下载')]
      if (fault) covered.push(fault)
      for (const f of failed.slice(0, 8)) {
        const entry = entries.find((e) => String(e.uid) === f.remote_id)
        covered.push((entry ? date(entry.mail.receivedAt) : f.name) + ' · 下载失败，待重试')
      }
      update(id, {
        state: complete ? 'completed' : 'partial',
        covered,
        failed: failed.length,
        lastChecked: Date.now()
      })
      return { complete }
    })
    readers.set(id, reader)
    update(id, { state: 'running' })
    void reader.start().then((status) => {
      if (readers.get(id) !== reader) return
      readers.delete(id)
      if (restart.delete(id)) {
        start(account)
        return
      }
      if (!['completed', 'partial'].includes(status.state) && !paused.has(id) && !sleeping && online)
        update(id, { state: status.state, covered: [status.reason, '部分范围尚未下载'] })
      if (status.state === 'completed') {
        const timer = setTimeout(() => start(account), pollInterval('inbox'))
        timer.unref()
        timers.set(id, timer)
      }
    })
  }
  function halt(id: string, state: string) {
    clearTimeout(timers.get(id))
    restart.delete(id)
    readers.get(id)?.suspend()
    update(id, { state })
  }
  function status(id: string): Status {
    return statuses.get(id) ?? { accountId: id, state: 'pending', failed: 0, covered: ['尚未下载'] }
  }
  async function dispatch(op: Targeted): Promise<Response> {
    const all = accounts()
    if (op.kind === 'messages:change') {
      if (op.input.action === 'trash' || op.input.action === 'restore') {
        const results = relocate.dispatch(
          op.input,
          all,
          (id) => online && !sleeping && status(id).state === 'completed'
        )
        for (const a of all.filter((a) => results.some((r) => r.item.accountId === a.id))) {
          notify(a.id, status(a.id).state)
          if (canFetch(a.id) && results.some((r) => r.item.accountId === a.id && r.result.ok)) {
            if (readers.has(a.id)) restart.add(a.id)
            else start(a)
          }
        }
        return { ok: true, value: results }
      }
      if (op.input.action === 'archiveLocal' || op.input.action === 'unarchiveLocal') {
        const archive = op.input.action === 'archiveLocal'
        const updateLocal = db.prepare(
          `UPDATE messages SET local_archived=?,revision=revision+1 WHERE account_id=? AND id=? AND revision=? AND content_state<>'removed' AND (? OR coalesce(json_extract(policy_json,'$.remoteGone'),0)=0)`
        )
        const results = op.input.items.map(({ accountId, id, revision }) => {
          const item = { accountId, id }
          const changed = updateLocal.run(Number(archive), accountId, id, revision, Number(archive))
          const result = changed.changes
            ? { ok: true as const, value: { ...item, revision: revision + 1 } }
            : {
                ok: false as const,
                error: {
                  code: 'CONFLICT' as const,
                  reason: '邮件位置有变化，请核对本地副本',
                  correlationId: randomUUID()
                }
              }
          return { item, result }
        })
        for (const a of all.filter((a) =>
          results.some((r) => r.item.accountId === a.id && r.result.ok)
        )) {
          notify(a.id, status(a.id).state)
          if (archive && canFetch(a.id) && !readers.has(a.id)) start(a)
        }
        return { ok: true, value: results }
      }
      const results = change.dispatch(
        op.input,
        all,
        (id) => online && !sleeping && ['completed', 'partial'].includes(status(id).state)
      )
      for (const id of new Set(
        results.map((r) => r.item.accountId).filter((id) => all.some((a) => a.id === id))
      ))
        notify(id, status(id).state)
      return { ok: true, value: results }
    }
    if (op.kind === 'messages:list') {
      if (op.input.accountIds?.some((id) => !all.some((a) => a.id === id))) return fail('POLICY')
      const incomplete = all.some(
        (a) =>
          (!op.input.accountIds || op.input.accountIds.includes(a.id)) &&
          status(a.id).state !== 'completed'
      )
      return listMessages(db, op.input, incomplete)
    }
    const id = op.input.accountId
    const scope = all.filter((a) => !id || a.id === id)
    if (id && !scope.length) return fail('POLICY')
    if (op.kind === 'sync:status')
      return {
        ok: true,
        value: scope.map((a) => {
          const current = status(a.id)
          const notes = change.notes(a.id)
          const moves = relocate.notes(a.id)
          const files = downloads.summary(a.id)
          const covered = files.missing
            ? [
                '节省空间 · ' + files.missing + ' 封较早正文尚未下载',
                ...current.covered.filter((c) => !c.includes('至今'))
              ]
            : current.covered
          return {
            ...current,
            state:
              current.state === 'completed' && moves.length
                ? 'moveReview'
                : notes.conflict && current.state === 'completed'
                  ? 'conflict'
                  : current.state,
            covered: [...covered, files.coverage, ...notes.lines, ...moves]
          }
        })
      }
    for (const a of scope) {
      if (a.disconnected) {
        if (id) return fail('AUTH')
        continue
      }
      if (op.input.mode === 'pause') {
        paused.add(a.id)
        halt(a.id, 'paused')
        continue
      }
      if (op.input.mode === 'retry') gaps.delete(a.id)
      paused.delete(a.id)
      if (!online || sleeping) {
        update(a.id, { state: 'offline' })
        continue
      }
      if (readers.has(a.id)) restart.add(a.id)
      else start(a)
    }
    return { ok: true, value: { jobId: randomUUID() } }
  }
  function connect(id?: string) {
    for (const a of accounts()) {
      if (id && a.id !== id) continue
      if (id && !a.disconnected && status(id).state === 'disconnected') paused.delete(id)
      if (options.gap && a.provider === 'gmail') gaps.add(a.id)
      if (a.disconnected) update(a.id, { state: 'disconnected' })
      else start(a)
    }
  }
  function setConnectivity(kind: 'online' | 'offline' | 'suspend' | 'resume') {
    if (kind === 'suspend' || kind === 'resume') sleeping = kind === 'suspend'
    else online = kind === 'online'
    for (const a of accounts()) {
      if (a.disconnected || paused.has(a.id)) continue
      if (sleeping || !online) halt(a.id, 'offline')
      else {
        const active = readers.get(a.id)
        if (active) restart.add(a.id)
        else start(a)
      }
    }
  }
  function close() {
    sleeping = true
    for (const timer of timers.values()) clearTimeout(timer)
    for (const reader of readers.values()) reader.suspend()
    readers.clear()
    options.vault?.key.fill(0)
  }
  function canFetch(id: string) {
    return online && !sleeping && ['completed', 'partial'].includes(status(id).state)
  }
  function hydrate(ref: Ref) {
    const a = accounts().find((a) => a.id === ref.accountId)
    if (a && canFetch(a.id) && downloads.hydrate(a, ref.id)) notify(a.id, status(a.id).state)
  }
  async function file(ref: Ref, action: 'download' | 'keep' | 'releaseCache'): Promise<Response> {
    const a = accounts().find((a) => a.id === ref.accountId)
    if (!a) return fail('POLICY')
    if (
      !canFetch(a.id) &&
      (action !== 'keep' ||
        !db
          .prepare('SELECT 1 FROM attachments WHERE account_id=? AND id=? AND blob_id IS NOT NULL')
          .get(a.id, ref.id))
    )
      return fail('NETWORK')
    try {
      await downloads.file(a, ref, action)
      notify(a.id, status(a.id).state)
      return { ok: true, value: { jobId: randomUUID() } }
    } catch (e) {
      if (e instanceof Error && e.message === 'POLICY') return fail('POLICY')
      if (
        (e instanceof Error && e.message === 'SPACE') ||
        (e as NodeJS.ErrnoException).code === 'ENOSPC'
      )
        return {
          ok: false,
          error: { code: 'STORAGE', reason: '磁盘空间不足，附件尚未保存', correlationId: randomUUID() }
        }
      return fail('STORAGE')
    }
  }
  async function disconnect(id: string) {
    const current = readers.get(id)
    paused.add(id)
    halt(id, 'disconnected')
    if (current) await current.start()
    clearTimeout(timers.get(id))
    timers.delete(id)
    update(id, { state: 'disconnected' })
  }
  return {
    connect,
    dispatch,
    setConnectivity,
    status,
    close,
    hydrate,
    file,
    disconnect,
    cleanup: downloads.cleanup
  }
}
