import { TaskPage, useBoard, initialRoute, type Route } from './tasks'
import { Sunrise, ClipboardList } from 'lucide-react'
import type { Task } from '../../shared/tasks'
import { Outbox } from './outbox'
import { Composer, startDraft } from './composer'
import type { DraftView, ComposeRequest } from '../../shared/writing'
import { draftView, type DraftList } from '../../shared/writing'
import { FilePenLine, SquarePen, Reply, ReplyAll, Forward } from 'lucide-react'
import { useBriefs } from './brief'
import { useCategories, useColumn, SettingsPanel } from './layout'
import { ListChecks, Tag } from 'lucide-react'
import { SearchActions } from './search-actions'
import { Lookup, Snippet, SearchTools } from './lookup'
import type { searchOutput, Hit, Saved } from '../../shared/search'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Mail,
  MailOpen,
  PanelLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Inbox,
  Star,
  Send,
  Settings,
  Plus,
  RefreshCw,
  CloudCheck,
  CloudOff,
  TriangleAlert,
  Paperclip,
  ShieldCheck,
  X,
  ArrowLeft
} from 'lucide-react'
import { Trash2, Undo2, Archive, ArchiveRestore } from 'lucide-react'
import { ReadingPane } from './reading'
import type { AccountView, Message, Detail, MailApi } from '../../../docs/v1.4/contracts/mail-api'
import type { syncState } from '../../shared/inbox'
import type { z } from 'zod'
import './workspace.css'
const emptyMessages: Message[] = []
const api = window.mailApi
type Status = z.infer<typeof syncState>
type View = 'inbox' | 'starred' | 'sent' | 'archived' | 'trash'
type Props = { accounts: AccountView[]; version: string; settings: ReactNode; add: () => void }
const names = {
  inbox: '收件箱',
  starred: '星标邮件',
  sent: '已发送',
  archived: '本地归档',
  trash: '回收站'
}
const labels: Record<string, string> = {
  running: '正在同步',
  conflict: '标记冲突',
  moveReview: '移动待核对',
  pending: '等待同步',
  backfill: '正在回填',
  completed: '已同步',
  offline: '离线',
  paused: '已暂停',
  partial: '部分下载失败',
  auth: '授权已过期',
  disconnected: '已断开'
}
const service = (account?: AccountView) =>
  account?.capabilities[0] === 'gmail'
    ? 'Gmail'
    : account?.capabilities[0] === '163'
      ? '163 邮箱'
      : '自定义'
const dot = (a?: AccountView) => (
  <i className={'account-dot ' + (a?.capabilities[0] === 'gmail' ? 'gmail' : 'other')} />
)
const key = (m: Message) => m.accountId + ':' + m.id
function stamp(t: number) {
  const d = new Date(t),
    now = new Date()
  if (now.toDateString() === d.toDateString())
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  if (new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString() === d.toDateString())
    return '昨天'
  return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}
function Popup({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="preferences"
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <section className="setup">
        <header>
          <h2>{title}</h2>
          <button onClick={close} aria-label="关闭">
            <X />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  )
}
export function Workspace({ accounts, version, settings, add }: Props) {
  const left = useColumn('sidebar', 230, 185, 300)
  const middle = useColumn('list', 338, 280, 450)
  const rules = useCategories()
  const [category, setCategory] = useState('')
  const [section, tab] = useState('邮箱账户')
  const [batch, setBatch] = useState(false)
  const [checked, check] = useState<Set<string>>(new Set())
  const [accountId, filter] = useState<string>()
  const [view, setView] = useState<View>('inbox')
  const [unread, onlyUnread] = useState(false)
  const [query, search] = useState('')
  const [scope, limitTo] = useState('')
  const [snippets, summarize] = useState(new Map<string, Hit>())
  const [painted, readyQuery] = useState('')
  const [cursor, page] = useState(0)
  const [next, more] = useState<string>()
  const preferred = useRef<string | undefined>(undefined)
  const ids = scope ? scope.split(',') : accounts.map((a) => a.accountId)
  const [localOnly, localMode] = useState(true)
  const criteria: Saved['query'] = { accountIds: ids, text: query, localOnly, filters: { unread } }
  function restore(q: Saved['query']) {
    submit(q.text)
    page(0)
    localMode(q.localOnly)
    onlyUnread(!!q.filters?.unread)
    limitTo(q.accountIds.join(','))
    open(false)
  }
  const [issue, notice] = useState('')
  const [broken, damaged] = useState(false)
  const [indexing, setIndexing] = useState(false)
  const origin = useRef<{ selected?: string; unread: boolean; top: number } | undefined>(undefined)
  const resume = useRef<number | undefined>(undefined)
  const [sidebar, toggle] = useState(() => window.innerWidth >= 1024)
  const [popup, show] = useState<'sync' | 'settings' | 'outbox'>()
  const [states, setStates] = useState<Status[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [items, setItems] = useState<Message[]>([])
  const [selected, select] = useState<string>()
  const [detail, setDetail] = useState<Detail>()
  const [error, setError] = useState('')
  const [update, refresh] = useState(0)
  const [revision, reload] = useState(0)
  const briefs = useBriefs(query ? emptyMessages : items, revision)
  const [route, routeTo] = useState<Route>(initialRoute)
  const board = useBoard(briefs, revision, route)
  const onBoard = route !== 'mail'
  const [reading, open] = useState(false)
  const [ready, loaded] = useState<string>()
  const [preserve, hold] = useState<string>()
  const [delay, setDelay] = useState(() => Number(localStorage.getItem('readDelay') ?? 2))
  const list = useRef<HTMLDivElement>(null)
  const account = (id?: string) => accounts.find((a) => a.accountId === id)
  const shown = items.find((m) => key(m) === selected)
  const [drafts, setDrafts] = useState<DraftList['items']>([])
  const [draftsOpen, openDrafts] = useState(false)
  const [draft, compose] = useState<DraftView>()
  useEffect(() => {
    if (!draft)
      void api.composer.list({}).then((r) => {
        if (r.ok) setDrafts(r.value.items)
      })
  }, [draft, draftsOpen])
  const start = async (mode: ComposeRequest['mode']) => {
    const id =
      mode === 'new'
        ? (accountId ?? accounts.find((a) => a.state === 'connected')?.accountId)
        : shown?.accountId
    if (!id || account(id)?.state !== 'connected') return setError('请先连接发件邮箱')
    const result = await startDraft({
      mode,
      accountId: id,
      ...(mode !== 'new' && shown ? { source: { accountId: id, id: shown.id } } : {})
    })
    if (!result) return setError('请先下载原文并核实邮件未被隔离')
    setError('')
    compose(result)
  }
  async function followDraft(v: Task) {
    if (!v.person || account(v.accountId)?.state !== 'connected') return
    const draft = await startDraft({ mode: 'new', accountId: v.accountId })
    if (!draft) return setError('未能创建草稿')
    draft.envelope.to = [{ address: v.person }]
    draft.envelope.subject = '跟进此前的询问'
    draft.editor.doc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '您好，想跟进此前的询问，请问目前是否有新的进展？谢谢。' }]
        }
      ]
    }
    compose(draft)
  }
  const pos = shown ? items.indexOf(shown) : -1
  const failures = states.filter(
    (s) => !['running', 'backfill', 'completed', 'pending', 'paused'].includes(s.state)
  )
  const offline = states.some((s) => s.state === 'offline')
  const state = offline
    ? '离线'
    : failures.some((s) => s.state === 'moveReview')
      ? '移动待核对'
      : failures.some((s) => s.state === 'conflict')
        ? '标记冲突'
        : failures.length && failures.every((s) => s.state === 'disconnected')
          ? '有邮箱已断开'
          : failures.length
            ? '同步异常'
            : states.some((s) => s.state === 'backfill')
              ? '正在回填'
              : states.some((s) => s.state === 'paused')
                ? '同步已暂停'
                : states.length && states.every((s) => s.state === 'completed')
                  ? '已同步'
                  : '正在同步'
  const Icon = offline
    ? CloudOff
    : failures.length
      ? TriangleAlert
      : state === '已同步'
        ? CloudCheck
        : RefreshCw
  const categoryName = rules.categories.find((r) => r.id === category)?.name
  const title = onBoard
    ? route === 'today'
      ? '今日晨报'
      : '待办跟踪'
    : query
      ? '搜索'
      : (categoryName ?? account(accountId)?.address ?? names[view])
  useEffect(() => {
    if (category && !categoryName) setCategory('')
  }, [category, categoryName])
  useEffect(() => {
    const width = window.matchMedia('(min-width:1024px)')
    const resize = () => toggle(width.matches)
    width.addEventListener('change', resize)
    // The window can cross the breakpoint between initial render and subscription.
    resize()
    return () => width.removeEventListener('change', resize)
  }, [])
  const marked = items.filter((m) => checked.has(key(m)))
  function cancelBatch() {
    check(new Set())
    setBatch(false)
  }
  function tick(m: Message) {
    const next = new Set(checked)
    if (next.has(key(m))) next.delete(key(m))
    else next.add(key(m))
    check(next)
  }
  function settingsFor(name: string) {
    tab(name)
    show('settings')
  }
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement
      if (
        e.isComposing ||
        e.defaultPrevented ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        popup ||
        draft ||
        draftsOpen ||
        onBoard ||
        el.closest('dialog,input,textarea,select,[contenteditable=true]')
      )
        return
      if (e.key === 'Escape') {
        const details = document.querySelector('details.security-actions[open]')
        if (details) details.removeAttribute('open')
        else if (batch) cancelBatch()
        else if (reading) open(false)
        else if (query) submit('')
        else if (sidebar && window.innerWidth < 1024) toggle(false)
        return
      }
      if (!batch && ['c', 'r', 'a'].includes(e.key)) {
        e.preventDefault()
        if (shown || e.key === 'c')
          void start(e.key === 'c' ? 'new' : e.key === 'r' ? 'reply' : 'replyAll')
        return
      }
      const direction = ['j', 'ArrowDown'].includes(e.key)
        ? 1
        : ['k', 'ArrowUp'].includes(e.key)
          ? -1
          : 0
      const item = items[pos + direction]
      if (!direction || !item || batch) return
      e.preventDefault()
      choose(item)
      list.current?.querySelectorAll('.letter')[pos + direction]?.scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  function submit(text: string) {
    routeTo('mail')
    if (text === query) return
    cancelBatch()
    if (!query) origin.current = { selected, unread, top: list.current?.scrollTop ?? 0 }
    page(0)
    more(undefined)
    search(text)
    setItems([])
    notice('')
    damaged(false)
    open(false)
    setError('')
    onlyUnread(text ? false : (origin.current?.unread ?? false))
    select(text ? undefined : origin.current?.selected)
    resume.current = text ? 0 : origin.current?.top
    if (!text) {
      limitTo('')
      localMode(true)
    }
  }
  async function rebuild() {
    setIndexing(true)
    const r = await api.search.index({
      action: 'rebuildText',
      accountIds: accounts.map((a) => a.accountId)
    })
    setIndexing(false)
    if (r.ok) refresh((n) => n + 1)
    else notice('重建未完成，原邮件仍可阅读')
  }
  useEffect(() => {
    if (items.length && resume.current !== undefined) {
      list.current?.scrollTo(0, resume.current)
      resume.current = undefined
    }
  }, [items])
  useEffect(() => api.subscribe('sync', () => refresh((n) => n + 1)), [])
  useEffect(() => {
    let active = true
    const request = { ...criteria, cursor: String(cursor), limit: 40, queryId: crypto.randomUUID() }
    void Promise.all([
      query
        ? api.search.query(request)
        : api.messages.list({
            category: category || undefined,
            accountIds: accountId ? [accountId] : undefined,
            folderId: view === 'trash' ? 'trash' : view === 'sent' ? 'sent' : 'inbox',
            starred: view === 'starred',
            archived: view === 'archived',
            unread
          }),
      api.sync.status({}),
      Promise.all(accounts.map((a) => api.accounts.folders({ accountId: a.accountId })))
    ]).then(([result, sync, folders]) => {
      if (!active) return
      if (sync.ok) setStates(sync.value)
      const totals: Record<string, number> = {}
      folders.forEach((f, i) => {
        if (f.ok)
          totals[accounts[i]!.accountId] = f.value.find((x) => x.purpose === 'inbox')?.unread ?? 0
      })
      setCounts(totals)
      if (!result.ok) {
        if (!query) return setError(result.error.reason)
        setItems([])
        damaged(result.error.code === 'STORAGE')
        return notice(
          result.error.code === 'STORAGE'
            ? '搜索索引不可用，原邮件仍可阅读'
            : result.error.code === 'INPUT'
              ? '请检查关键词或筛选条件'
              : '搜索暂时不可用'
        )
      }
      let rows: Message[]
      if ('queryId' in result.value) {
        const hits = result.value as z.infer<typeof searchOutput>
        rows = hits.items.map((r) => r.source)
        summarize(new Map(hits.items.map((r) => [key(r.source), r])))
        readyQuery(hits.queryId)
        more(hits.next)
        if (!cursor && !hits.next && !hits.items.some((h) => h.exact)) {
          void api.search.more(request).then((r) => {
            if (!active || !r.ok || r.value.queryId !== request.queryId) return
            const merged = r.value.items
            if (
              merged.length === hits.items.length &&
              merged.every((m, i) => key(m.source) === key(hits.items[i]!.source))
            )
              return
            summarize(new Map(merged.map((h) => [key(h.source), h])))
            setItems(merged.map((h) => h.source))
            select((last) =>
              last && merged.some((h) => key(h.source) === last)
                ? last
                : merged[0] && key(merged[0].source)
            )
          })
        }
        notice(hits.incomplete ? '部分历史尚未下载，仅显示本机结果' : '')
        damaged(false)
      } else rows = result.value.items
      setItems(rows)
      const target = preferred.current
      preferred.current = undefined
      if (target && rows.some((m) => key(m) === target)) {
        select(target)
        open(true)
        return
      }
      select((last) => (last && rows.some((m) => key(m) === last) ? last : rows[0] && key(rows[0])))
    })
    return () => {
      active = false
    }
  }, [
    accountId,
    view,
    unread,
    accounts,
    update,
    query,
    scope,
    cursor,
    localOnly,
    category,
    rules.revision
  ])
  useEffect(() => {
    setDetail(undefined)
    if (!shown || onBoard) return
    let active = true
    void api.messages.detail({ accountId: shown.accountId, id: shown.id }).then((result) => {
      if (!active) return
      if (result.ok) setDetail(result.value)
      else setError(result.error.reason)
    })
    return () => {
      active = false
    }
  }, [shown?.accountId, shown?.id, revision, onBoard])
  function movable(m: Message) {
    const a = account(m.accountId)
    return a?.state === 'connected' && a.capabilities.some((c) => c === 'MOVE' || c === 'UIDPLUS')
  }
  async function relocate(m: Message) {
    if (!movable(m)) return
    const { accountId, id, revision } = m
    const request = { items: [{ accountId, id, revision }], intentId: crypto.randomUUID() }
    let result
    if (!query && view === 'trash') result = await api.messages.change({ ...request, action: 'restore' })
    else {
      const confirmation = await api.confirm({ ...request, purpose: 'trash' })
      if (!confirmation.ok) {
        if (confirmation.error.code !== 'CANCELLED') setError(confirmation.error.reason)
        return
      }
      result = await api.messages.change({ ...request, action: 'trash', ...confirmation.value })
    }
    const changed = result.ok ? result.value[0]?.result : result
    if (changed && !changed.ok) setError(changed.error.reason)
    else setError('')
  }
  async function change(
    m: Message,
    action: 'seen' | 'unseen' | 'star' | 'unstar' | 'archiveLocal' | 'unarchiveLocal'
  ) {
    if (action === 'unseen') hold(key(m))
    const { accountId, id, revision } = m
    const result = await api.messages.change({
      items: [{ accountId, id, revision }],
      intentId: crypto.randomUUID(),
      action
    })
    const changed = result.ok ? result.value[0]?.result : result
    if (changed && !changed.ok) setError(changed.error.reason)
    else setError('')
  }
  useEffect(() => {
    if (
      onBoard ||
      !reading ||
      batch ||
      popup ||
      draft ||
      draftsOpen ||
      !shown?.unread ||
      !detail ||
      detail.blocks[0]?.text === '正文尚未下载' ||
      selected === preserve ||
      detail.renderTicket !== ready ||
      !delay ||
      detail.warnings.some((w) => w.startsWith('已隔离'))
    )
      return
    let timer: number | undefined
    function reset() {
      window.clearTimeout(timer)
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        timer = window.setTimeout(() => {
          if (document.visibilityState === 'visible' && document.hasFocus() && shown)
            void change(shown, 'seen')
        }, delay * 1000)
      }
    }
    const stop = () => window.clearTimeout(timer)
    reset()
    window.addEventListener('blur', stop)
    window.addEventListener('focus', reset)
    document.addEventListener('visibilitychange', reset)
    return () => {
      stop()
      window.removeEventListener('blur', stop)
      window.removeEventListener('focus', reset)
      document.removeEventListener('visibilitychange', reset)
    }
  }, [
    reading,
    batch,
    popup,
    draft,
    draftsOpen,
    selected,
    preserve,
    ready,
    delay,
    shown?.revision,
    shown?.unread,
    detail
  ])
  async function applyBatch(
    action:
      'seen' | 'unseen' | 'star' | 'unstar' | 'archiveLocal' | 'unarchiveLocal' | 'trash' | 'restore'
  ) {
    const entries = marked.map(({ accountId, id, revision }) => ({ accountId, id, revision }))
    const pending = { items: entries, intentId: crypto.randomUUID() }
    let response
    if (action === 'trash') {
      const result = await api.confirm({ purpose: 'trash', ...pending })
      if (!result.ok) return
      response = await api.messages.change({ ...pending, action, ...result.value })
    } else response = await api.messages.change({ ...pending, action })
    if (!response.ok) {
      setError(response.error.reason)
      return
    }
    const failed = response.value.filter((r) => !r.result.ok)
    if (failed.length) {
      check(new Set(failed.map((r) => r.item.accountId + ':' + r.item.id)))
      setError(failed.length + ' 封未完成，已保留选择，请检查同步状态')
    } else {
      cancelBatch()
      setError('')
    }
  }
  function navigate(next: View, id?: string, group = '') {
    routeTo('mail')
    cancelBatch()
    setCategory(group)
    if (query) {
      setItems([])
      select(undefined)
      search('')
      limitTo('')
      notice('')
      damaged(false)
    }
    setView(next)
    filter(id)
    onlyUnread(false)
    open(false)
    setError('')
    if (next !== view || id !== accountId || unread || group !== category) {
      setItems([])
      select(undefined)
    }
    if (window.innerWidth < 1024) toggle(false)
    list.current?.scrollTo(0, 0)
  }
  function choose(m: Message) {
    routeTo('mail')
    hold(undefined)
    open(true)
    select(key(m))
    setError('')
  }
  async function run(mode: Parameters<MailApi['sync']['run']>[0]['mode'], id?: string) {
    const r = await api.sync.run({ accountId: id, mode })
    if (!r.ok) setError(r.error.reason)
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  return (
    <main
      className={'workspace' + (sidebar ? ' expanded' : '') + (reading || onBoard ? ' reading' : '')}
    >
      <header className="bar">
        <button aria-label="切换侧栏" aria-expanded={sidebar} onClick={() => toggle(!sidebar)}>
          <PanelLeft />
        </button>
        <span className="logo">
          <Mail />
        </span>
        <b>往来</b>
        <span className="relay">Relay</span>
        <ChevronRight />
        <span className="path">{title}</span>
        <Lookup
          query={query}
          submit={submit}
          ids={ids}
          restore={restore}
          pick={(h, q) => {
            if (q === query && items.some((m) => key(m) === key(h.source))) choose(h.source)
            else {
              preferred.current = key(h.source)
              submit(q)
              page(0)
              refresh((n) => n + 1)
            }
          }}
        />
        <button
          className={'sync-indicator' + (failures.length ? ' attention' : '')}
          onClick={() => show('sync')}
          aria-label="同步状态"
        >
          <Icon />
          {state}
        </button>
      </header>
      <div
        className="panes"
        style={{ '--side': left.size + 'px', '--middle': middle.size + 'px' } as React.CSSProperties}
      >
        {sidebar && (
          <>
            <nav className="mail-nav" aria-label="邮箱">
              <div className="nav-scroll">
                <button
                  className="new-mail"
                  disabled={!accounts.some((a) => a.state === 'connected')}
                  onClick={() => start('new')}
                >
                  <SquarePen />
                  新建邮件
                </button>
                <button
                  aria-current={route === 'today'}
                  onClick={() => {
                    navigate('inbox')
                    routeTo('today')
                  }}
                >
                  <Sunrise />
                  今日晨报
                </button>
                <button
                  aria-current={route === 'tasks'}
                  onClick={() => {
                    navigate('inbox')
                    routeTo('tasks')
                  }}
                >
                  <ClipboardList />
                  待办跟踪<span>{board.board?.counts.pending || ''}</span>
                </button>
                <button
                  aria-current={!onBoard && view === 'inbox' && !accountId && !category}
                  onClick={() => navigate('inbox')}
                >
                  <Inbox />
                  全部邮箱<span>{total || ''}</span>
                </button>
                {accounts.map((a) => (
                  <button
                    key={a.accountId}
                    className="mailbox"
                    aria-current={accountId === a.accountId}
                    title={a.address}
                    onClick={() => navigate('inbox', a.accountId)}
                  >
                    {dot(a)}
                    <span>{a.address}</span>
                    <small>{counts[a.accountId] || ''}</small>
                  </button>
                ))}
                <button className="add" onClick={add}>
                  <Plus />
                  添加邮箱
                </button>
                <hr />
                <button aria-current={view === 'starred'} onClick={() => navigate('starred')}>
                  <Star />
                  星标邮件
                </button>
                <details className="folders" open>
                  <summary>
                    <ChevronDown />
                    分类
                  </summary>
                  {rules.categories.map((r) => (
                    <button
                      key={r.id}
                      aria-current={category === r.id}
                      onClick={() => navigate('inbox', undefined, r.id)}
                    >
                      <Tag />
                      {r.name}
                    </button>
                  ))}
                  <button onClick={() => settingsFor('邮件规则')}>
                    <Plus />
                    分类设置
                  </button>
                </details>
                <details className="folders" open>
                  <summary>
                    <ChevronDown />
                    更多文件夹
                  </summary>
                  <button aria-current={view === 'sent'} onClick={() => navigate('sent')}>
                    <Send />
                    已发送
                  </button>
                  <button onClick={() => show('outbox')}>
                    <Send />
                    发件箱
                  </button>
                  <button aria-label="草稿" onClick={() => openDrafts(true)}>
                    <FilePenLine />
                    草稿<span>{drafts.length || ''}</span>
                  </button>
                  <button aria-current={view === 'archived'} onClick={() => navigate('archived')}>
                    <Archive />
                    本地归档
                  </button>
                  <button aria-current={view === 'trash'} onClick={() => navigate('trash')}>
                    <Trash2 />
                    回收站
                  </button>
                </details>
              </div>
              <button onClick={() => settingsFor('邮箱账户')}>
                <Settings />
                设置
              </button>
              <div className="environment">
                <ShieldCheck />
                本地模拟<output>v{version}</output>
              </div>
            </nav>
            {left.divider}
          </>
        )}
        <section className="mail-list">
          <div className="list-tools">
            <h1>{onBoard ? '最新邮件' : query ? '搜索结果' : (categoryName ?? names[view])}</h1>
            <button
              aria-label="多选"
              title="多选"
              aria-pressed={batch}
              onClick={() => {
                if (batch) cancelBatch()
                else {
                  setBatch(true)
                  open(false)
                }
              }}
            >
              <ListChecks />
            </button>
            <button
              aria-pressed={unread}
              onClick={() => {
                cancelBatch()
                onlyUnread(!unread)
                open(false)
              }}
            >
              未读
            </button>
            <button aria-label="刷新" onClick={() => run('refresh', accountId)}>
              <RefreshCw />
            </button>
          </div>
          {query && (
            <div className="search-options">
              <select
                aria-label="搜索范围"
                value={scope}
                onChange={(e) => {
                  page(0)
                  setItems([])
                  limitTo(e.target.value)
                  open(false)
                }}
              >
                <option value="">全部邮箱</option>
                {scope.includes(',') && <option value={scope}>已选 {ids.length} 个邮箱</option>}
                {accounts.map((a) => (
                  <option key={a.accountId} value={a.accountId}>
                    {a.address}
                  </option>
                ))}
              </select>
              <SearchActions
                key={JSON.stringify([query, scope, revision])}
                value={criteria}
                accounts={accounts.filter((a) => ids.includes(a.accountId))}
                items={items}
                changed={() => refresh((n) => n + 1)}
                open={(m) => {
                  setItems((old) => (old.some((x) => key(x) === key(m)) ? old : [...old, m]))
                  choose(m)
                }}
              />
              <SearchTools key={JSON.stringify(criteria)} value={criteria} apply={restore} />
              {issue && <p>{issue}</p>}
              {broken && (
                <button onClick={rebuild} disabled={indexing}>
                  {indexing ? '正在重建…' : '重建搜索索引'}
                </button>
              )}
            </div>
          )}
          {batch && (
            <div className="multi">
              <button
                aria-label="全选当前列表"
                onClick={() =>
                  check(marked.length === items.length ? new Set() : new Set(items.map(key)))
                }
              >
                全选 {marked.length || ''}
              </button>
              <button
                title="批量已读"
                aria-label="批量已读"
                disabled={!marked.length}
                onClick={() => applyBatch('seen')}
              >
                <MailOpen />
              </button>
              <button
                title="批量未读"
                aria-label="批量未读"
                disabled={!marked.length}
                onClick={() => applyBatch('unseen')}
              >
                <Mail />
              </button>
              <button
                title={marked.length && marked.every((m) => m.flagged) ? '批量取消星标' : '批量标星'}
                aria-label={
                  marked.length && marked.every((m) => m.flagged) ? '批量取消星标' : '批量标星'
                }
                disabled={!marked.length}
                onClick={() => applyBatch(marked.every((m) => m.flagged) ? 'unstar' : 'star')}
              >
                <Star />
              </button>
              {!query && view !== 'trash' && (
                <button
                  title="批量归档或取消归档"
                  aria-label="批量归档或取消归档"
                  disabled={!marked.length}
                  onClick={() => applyBatch(view === 'archived' ? 'unarchiveLocal' : 'archiveLocal')}
                >
                  <Archive />
                </button>
              )}
              {!query && ['inbox', 'starred', 'trash'].includes(view) && (
                <button
                  aria-label={view === 'trash' ? '批量还原' : '批量回收'}
                  title={view === 'trash' ? '批量还原' : '批量移至回收站'}
                  disabled={!marked.length || !marked.every(movable)}
                  onClick={() => applyBatch(view === 'trash' ? 'restore' : 'trash')}
                >
                  {view === 'trash' ? <Undo2 /> : <Trash2 />}
                </button>
              )}
              <button aria-label="取消多选" onClick={cancelBatch}>
                <X />
              </button>
            </div>
          )}
          <div className="rows" ref={list} data-query-id={query ? painted : undefined}>
            {items.map((m) => (
              <div className="row-shell" key={key(m)}>
                <button
                  aria-pressed={batch ? checked.has(key(m)) : undefined}
                  className={'letter' + (m.unread ? ' unread' : '')}
                  aria-current={!onBoard && key(m) === selected}
                  onClick={() => (batch ? tick(m) : choose(m))}
                >
                  {batch && <span className="check">{checked.has(key(m)) ? '✓' : ''}</span>}
                  <span className="from">
                    <strong>{m.from.label || m.from.address}</strong>
                    <time>{stamp(m.time)}</time>
                  </span>
                  <span className="subject" title={m.subject}>
                    {briefs.get(key(m))?.title || m.subject || '（无主题）'}
                  </span>
                  {query && <Snippet hit={snippets.get(key(m))} />}
                  <span className="tags">
                    {dot(account(m.accountId))}
                    {service(account(m.accountId))}
                    {briefs.get(key(m))?.category && <span>{briefs.get(key(m))?.category}</span>}
                    {m.attachmentCount > 0 && <Paperclip />}
                    {m.flagged && <Star className="starred" />}
                  </span>
                </button>
                {!batch && (
                  <div className="row-actions">
                    <button
                      aria-label={m.flagged ? '取消此邮件星标' : '为此邮件标星'}
                      title={m.flagged ? '取消星标' : '标星'}
                      onClick={() => change(m, m.flagged ? 'unstar' : 'star')}
                    >
                      <Star />
                    </button>
                    <button
                      aria-label={m.unread ? '将此邮件标为已读' : '将此邮件标为未读'}
                      title={m.unread ? '标为已读' : '标为未读'}
                      onClick={() => change(m, m.unread ? 'seen' : 'unseen')}
                    >
                      {m.unread ? <MailOpen /> : <Mail />}
                    </button>
                    {!query && view !== 'trash' && (
                      <button
                        aria-label={view === 'archived' ? '从归档移出此邮件' : '在本机归档此邮件'}
                        title={view === 'archived' ? '取消归档' : '归档到本机'}
                        onClick={() =>
                          change(m, view === 'archived' ? 'unarchiveLocal' : 'archiveLocal')
                        }
                      >
                        <Archive />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
            {query && (cursor > 0 || next) && (
              <div className="search-page">
                {cursor > 0 && (
                  <button
                    onClick={() => {
                      page(cursor - 40)
                      resume.current = 0
                    }}
                  >
                    上一页
                  </button>
                )}
                {next && (
                  <button
                    onClick={() => {
                      page(Number(next))
                      resume.current = 0
                    }}
                  >
                    下一页
                  </button>
                )}
              </div>
            )}
            {!items.length && !broken && (
              <p className="empty">
                {query ? '本机未找到匹配邮件' : unread ? '本机暂无未读邮件' : '本机暂无邮件'}
              </p>
            )}
          </div>
        </section>
        {middle.divider}
        <section className="reader">
          {onBoard ? (
            <TaskPage
              briefs={briefs}
              key={route}
              home={route === 'today'}
              data={board}
              accounts={accounts}
              draft={followDraft}
              exit={() => {
                routeTo('mail')
                open(false)
              }}
              settings={() => settingsFor('邮件规则')}
            />
          ) : (
            <>
              <div className="reader-tools">
                <button className="reader-back" aria-label="返回列表" onClick={() => open(false)}>
                  <ArrowLeft />
                </button>
                {shown && (
                  <>
                    <span>
                      {dot(account(shown.accountId))}
                      {service(account(shown.accountId))}
                    </span>
                    <button aria-label="回复" title="回复 (R)" onClick={() => start('reply')}>
                      <Reply />
                    </button>
                    {detail && detail.to.length + detail.cc.length > 1 && (
                      <button
                        aria-label="全部回复"
                        title="全部回复 (A)"
                        onClick={() => start('replyAll')}
                      >
                        <ReplyAll />
                      </button>
                    )}
                    <button aria-label="转发" title="转发" onClick={() => start('forward')}>
                      <Forward />
                    </button>
                    <button
                      className="mark"
                      title={shown.flagged ? '取消星标' : '标星'}
                      aria-label={shown.flagged ? '取消星标' : '标星'}
                      onClick={() => change(shown, shown.flagged ? 'unstar' : 'star')}
                    >
                      <Star className={shown.flagged ? 'starred' : ''} />
                    </button>
                    <button
                      title={shown.unread ? '标为已读' : '标为未读'}
                      aria-label={shown.unread ? '标为已读' : '标为未读'}
                      onClick={() => change(shown, shown.unread ? 'seen' : 'unseen')}
                    >
                      {shown.unread ? <MailOpen /> : <Mail />}
                    </button>
                    {!query && view !== 'trash' && (
                      <button
                        title={view === 'archived' ? '取消归档' : '归档到本机'}
                        aria-label={view === 'archived' ? '取消归档' : '归档到本机'}
                        onClick={() =>
                          change(shown, view === 'archived' ? 'unarchiveLocal' : 'archiveLocal')
                        }
                      >
                        {view === 'archived' ? <ArchiveRestore /> : <Archive />}
                      </button>
                    )}
                    {!query && ['inbox', 'starred', 'trash'].includes(view) && (
                      <button
                        disabled={!movable(shown)}
                        aria-label={view === 'trash' ? '还原邮件' : '移至回收站'}
                        title={
                          !movable(shown)
                            ? '缺少安全移动能力，可本地归档'
                            : view === 'trash'
                              ? '还原至收件箱'
                              : '移至原邮箱回收站'
                        }
                        onClick={() => relocate(shown)}
                      >
                        {view === 'trash' ? <Undo2 /> : <Trash2 />}
                      </button>
                    )}
                    <small>
                      {pos + 1} / {items.length}
                    </small>
                    <button
                      disabled={pos < 1}
                      aria-label="上一封"
                      onClick={() => choose(items[pos - 1]!)}
                    >
                      <ChevronUp />
                    </button>
                    <button
                      disabled={pos + 1 >= items.length}
                      aria-label="下一封"
                      onClick={() => choose(items[pos + 1]!)}
                    >
                      <ChevronDown />
                    </button>
                  </>
                )}
              </div>
              {error && <p role="alert">{error}</p>}
              {detail && shown && key(detail) === selected ? (
                <div className="paper" key={selected}>
                  {query && (
                    <div className="search-origin">
                      <div>
                        <Snippet hit={snippets.get(key(shown!))} />
                      </div>
                      {snippets.get(key(shown!))?.coverage?.map((x, i) => (
                        <small key={i}>{x} </small>
                      ))}
                      <button onClick={() => submit('from:' + detail.from.address)}>查发件人</button>
                      <button onClick={() => submit('from:@' + detail.from.address.split('@')[1])}>
                        同域名
                      </button>
                      <button onClick={() => submit('from:' + detail.from.address + ' has:attachment')}>
                        往来附件
                      </button>
                    </div>
                  )}
                  <ReadingPane
                    brief={briefs.get(key(detail))}
                    ready={() => loaded(detail.renderTicket)}
                    message={detail}
                    key={detail.renderTicket}
                    reload={() => {
                      reload((n) => n + 1)
                      refresh((n) => n + 1)
                    }}
                  />
                </div>
              ) : (
                <div className="placeholder">
                  <Mail />
                  {shown ? '正在打开邮件…' : '选择一封邮件阅读'}
                </div>
              )}
            </>
          )}
        </section>
      </div>
      {draftsOpen && (
        <Popup title="本机草稿" close={() => openDrafts(false)}>
          <div className="drafts-list">
            {drafts.length === 0 && <p>还没有本机草稿</p>}
            {drafts.map((row) => (
              <button
                key={row.accountId + row.id}
                onClick={async () => {
                  const r = await api.composer.get({ accountId: row.accountId, id: row.id })
                  if (!r.ok) return setError(r.error.reason)
                  openDrafts(false)
                  compose(draftView.parse(r.value))
                }}
              >
                <div>
                  <strong>{row.subject || '无主题'}</strong>
                  <p>{account(row.accountId)?.address}</p>
                </div>
                <small>
                  v{row.revision} · {stamp(row.updatedAt)}
                </small>
              </button>
            ))}
          </div>
        </Popup>
      )}
      {draft && (
        <Composer
          initial={draft}
          accounts={accounts}
          close={(queued) => {
            compose(undefined)
            if (queued) show('outbox')
          }}
        />
      )}
      {popup === 'outbox' && (
        <Popup title="发件箱" close={() => show(undefined)}>
          <Outbox
            accounts={accounts}
            edit={(draft) => {
              show(undefined)
              compose(draft)
            }}
          />
        </Popup>
      )}
      {popup && popup !== 'outbox' && (
        <Popup title={popup === 'settings' ? '设置' : '同步状态'} close={() => show(undefined)}>
          {popup === 'settings' ? (
            <SettingsPanel
              accounts={accounts}
              detail={detail}
              accountPanel={settings}
              rulePanel={rules.panel}
              delay={delay}
              setDelay={setDelay}
              initial={section}
              version={version}
            />
          ) : (
            states.map((s) => (
              <div key={s.accountId} className="coverage">
                <strong>{account(s.accountId)?.address}</strong>
                <p className={failures.includes(s) ? 'warning' : ''}>
                  {labels[s.state] ?? '同步异常'}
                  {s.failed > 0 ? ' · ' + s.failed + ' 封失败' : ''}
                </p>
                {s.covered.map((c, i) => (
                  <p key={i}>{c}</p>
                ))}
                {s.lastChecked && <p>上次核对　{new Date(s.lastChecked).toLocaleString('zh-CN')}</p>}
                <div>
                  {s.state === 'auth' || s.state === 'disconnected' ? (
                    <button onClick={() => settingsFor('邮箱账户')}>检查账户连接</button>
                  ) : (
                    s.state !== 'offline' && (
                      <>
                        <button
                          onClick={() => run(s.state === 'paused' ? 'resume' : 'pause', s.accountId)}
                        >
                          {s.state === 'paused' ? '继续同步' : '暂停同步'}
                        </button>
                        {failures.includes(s) && s.state !== 'conflict' && (
                          <button onClick={() => run('retry', s.accountId)}>重试</button>
                        )}
                      </>
                    )
                  )}
                </div>
              </div>
            ))
          )}
        </Popup>
      )}
    </main>
  )
}
