import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  ChevronDown,
  Circle,
  Clock3,
  Plus,
  Sunrise,
  Undo2
} from 'lucide-react'
import type { Brief } from '../../shared/language'
import type { Board, Mutation, Task, Preview } from '../../shared/tasks'
import type { AccountView, Detail } from '../../../docs/v1.4/contracts/mail-api'
import { ReadingPane } from './reading'
import './tasks.css'
const api = window.mailApi.todos
const version = ({ accountId, id, revision }: Task) => ({ accountId, id, revision })
export type Route = 'mail' | 'today' | 'tasks'
const today = () => new Date().toLocaleDateString('sv-SE')
export function initialRoute(): Route {
  const start = localStorage.getItem('taskHome') ?? 'today'
  const previous = localStorage.getItem('taskView')
  if (localStorage.getItem('taskDay') !== today() && start !== 'last')
    return start === 'today' ? 'today' : 'mail'
  return previous === 'tasks' || previous === 'today' ? previous : 'mail'
}
export function useBoard(trigger: unknown, revision: number, route: Route) {
  const [board, set] = useState<Board>()
  const [error, report] = useState('')
  const count = useRef(0)
  async function reload() {
    const n = ++count.current
    const r = await api.digest({})
    if (n !== count.current) return
    if (r.ok) {
      set(r.value)
      report('')
    } else {
      set(undefined)
      report('事项暂不可用，请刷新')
    }
  }
  useEffect(() => {
    localStorage.setItem('taskDay', today())
    localStorage.setItem('taskView', route)
    const refresh = () => void reload()
    const auth = () => {
      set(undefined)
      refresh()
    }
    const id = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    window.addEventListener('relay:tasks', refresh)
    window.addEventListener('relay:language', auth)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('relay:tasks', refresh)
      window.removeEventListener('relay:language', auth)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [route])
  useEffect(() => {
    const t = window.setTimeout(() => void reload(), 120)
    return () => clearTimeout(t)
  }, [trigger, revision, route])
  return { board, reload, error }
}
const tabs = { pending: '待我处理', waiting: '等对方', done: '已完成' }
const labels = { due: '截止', promised: '承诺', shipment: '计划发货', followup: '跟进', snoozed: '提醒' }
function TimeList({ v }: { v: Task }) {
  return (
    <>
      {Object.entries(v.timeDetails).map(
        ([k, w]) =>
          w && (
            <p key={k}>
              {labels[k as keyof typeof labels]} · {w.original}　{w.localDate} {w.zone} ·{' '}
              {w.precision === 'date'
                ? '日期'
                : w.precision === 'ambiguous'
                  ? '待确认'
                  : '时刻 · 本机 ' + new Date(w.at!).toLocaleString('zh-CN')}
            </p>
          )
      )}
    </>
  )
}
type Props = {
  home: boolean
  briefs: Map<string, Brief>
  data: ReturnType<typeof useBoard>
  accounts: AccountView[]
  draft: (task: Task) => void
  exit: () => void
  settings: () => void
}
export function TaskPage({ home, briefs, data, accounts, draft, exit, settings }: Props) {
  const { board: b, reload, error } = data
  const [tab, choose] = useState<Task['status']>(() => {
    const saved = localStorage.getItem('todoTab')
    return saved === 'done' || saved === 'waiting' ? saved : 'pending'
  })
  const [filter, setFilter] = useState('')
  const [selected, select] = useState('')
  const [editing, edit] = useState('')
  const [note, say] = useState('')
  const [newItem, create] = useState(false)
  const [detail, read] = useState<Detail>()
  const pane = useRef<HTMLDivElement>(null)
  const [preview, show] = useState<Preview>()
  const top = useRef(0)
  const picker = accounts.filter((a) => a.state === 'connected')
  const account = (v: Task) => accounts.find((a) => a.accountId === v.accountId)?.label
  const pageKey = 'taskY.' + (home ? 'today' : tab)
  useEffect(() => {
    if (pane.current && b) pane.current.scrollTop = Number(localStorage.getItem(pageKey) || 0)
  }, [pageKey, !!b])
  useEffect(() => {
    const clear = () => {
      read(undefined)
      show(undefined)
    }
    window.addEventListener('relay:language', clear)
    return () => window.removeEventListener('relay:language', clear)
  }, [])
  if (!b)
    return (
      <div className="day-page">
        {error || '正在整理本机事项…'} {error && <button onClick={reload}>刷新</button>}
      </div>
    )
  const info = b.counts
  const entries = b.items.filter(
    (v) =>
      v.status === tab &&
      (tab !== 'pending' ||
        (filter === 'review'
          ? v.needsReview
          : filter === 'mine'
            ? v.commitment && !v.history
            : !v.history && !v.needsReview))
  )
  async function change(input: Mutation) {
    const r = await api.change(input)
    say(r.ok ? '' : '事项已变化，请刷新并核对原件')
    if (r.ok) {
      select('')
      edit('')
    }
    await reload()
  }
  async function open(ref: Brief['source']) {
    const r = await window.mailApi.messages.detail({ accountId: ref.accountId, id: ref.id })
    if (!r.ok || r.value.revision !== ref.revision) return say('原件已变化或无权读取，请刷新')
    top.current = pane.current?.scrollTop ?? 0
    read(r.value)
  }
  async function push(action: 'preview' | 'cancel' | 'push') {
    say('')
    if (action === 'preview') {
      const r = await api.previewPush({ localDay: b!.localDay })
      if (r.ok) show(r.value)
      else say('当前没有可推送的内容，或授权已变化。')
    } else if (preview) {
      const r = await api[action]({ previewId: preview.previewId })
      show(undefined)
      say(
        r.ok
          ? action === 'push'
            ? '本机模拟接收端已收到晨报'
            : '已取消'
          : r.error.code === 'CANCELLED'
            ? '已取消'
            : '推送未完成，请检查权限并重新预览。本地晨报仍可用。'
      )
    }
  }
  const card = (v: Task) => {
    const expanded = selected === v.id
    const ref = version(v)
    const action = (a: 'complete' | 'restore' | 'confirm' | 'dismiss') =>
      void change({ action: a, todo: ref })
    const list = b.items.filter(
      (other) => v.accountId === other.accountId && other.id !== v.id && other.status !== 'done'
    )
    const dates = v.timeDetails
    const when =
      dates.snoozed ?? (v.status === 'waiting' ? dates.followup : (dates.due ?? dates.promised))
    const late =
      when === dates.due &&
      when &&
      when.precision !== 'ambiguous' &&
      v.status === 'pending' &&
      !v.needsReview &&
      (when.at !== undefined
        ? when.at < Date.now()
        : !!when.localDate &&
          when.localDate < new Date().toLocaleDateString('sv-SE', { timeZone: when.zone }))
    return (
      <article key={v.id} id={'work-' + v.id} className={'work-entry' + (expanded ? ' selected' : '')}>
        <button
          aria-expanded={expanded}
          className="work-row"
          onClick={() => {
            select(expanded ? '' : v.id)
            edit('')
            say('')
          }}
        >
          {v.status === 'done' ? <Check /> : v.status === 'waiting' ? <Clock3 /> : <Circle />}
          <span>
            <strong>{v.title}</strong>
            <small>
              {account(v)}
              {v.commitment ? ' · 我的承诺' : ''}
              {v.history ? ' · 历史候选' : v.needsReview ? ' · 待确认' : ''}
              {v.risk ? ' · 人工确认' : ''}
              {v.priority !== 'normal' ? ' · ' + (v.priority === 'urgent' ? '紧急' : '重要') : ''} ·{' '}
              {v.change || v.reason}
            </small>
          </span>
          {when && (
            <time className={late ? 'late' : ''}>
              {late ? '逾期 · ' : dates.snoozed ? '延后 · ' : ''}
              {when.localDate || when.original}
            </time>
          )}
          <ChevronDown />
        </button>
        {expanded && (
          <div className="work-more">
            <p>
              责任人 · {v.owner}　{v.reason}
            </p>
            <TimeList v={v} />
            {v.evidence.map((e, i) => (
              <button
                disabled={e.locator.startsWith('outbox:') || e.kind === 'attachment'}
                key={i}
                className="work-quote"
                onClick={() => open(e.source)}
              >
                {e.kind === 'attachment' ? '附件' : e.kind === 'sent' ? '已发' : '原文'} · {e.quote}
              </button>
            ))}
            <div className="work-actions">
              {v.status === 'done' ? (
                <button onClick={() => action('restore')}>
                  <Undo2 />
                  恢复事项
                </button>
              ) : (
                <>
                  {v.needsReview && (
                    <>
                      <button className="work-primary" onClick={() => action('confirm')}>
                        确认处理
                      </button>
                      <button onClick={() => action('dismiss')}>忽略</button>
                    </>
                  )}
                  {v.status === 'waiting' && (
                    <button className="work-primary" onClick={() => draft(v)}>
                      草拟跟进
                    </button>
                  )}
                  <button onClick={() => action('complete')}>
                    <Check />
                    {v.status === 'waiting' ? '结束等待' : '标记完成'}
                  </button>
                  {[
                    '编辑',
                    '延后',
                    v.status === 'waiting' ? '跟进日期' : '转交',
                    ...(v.evidence.length ? ['拆分'] : []),
                    ...(list.length ? ['合并'] : [])
                  ].map((n) => (
                    <button key={n} onClick={() => edit(n)}>
                      {n}
                    </button>
                  ))}
                </>
              )}
            </div>
            {editing && (
              <form
                key={editing}
                onSubmit={(ev) => {
                  ev.preventDefault()
                  const fd = new FormData(ev.currentTarget),
                    get = (name: string) => String(fd.get(name) ?? '')
                  if (editing === '编辑')
                    void change({
                      todo: ref,
                      action: 'edit',
                      title: get('title'),
                      priority: get('priority') as Task['priority'],
                      due: get('due') === (dates.due?.localDate ?? '') ? undefined : get('due') || null
                    })
                  if (editing === '延后' || editing === '跟进日期')
                    void change({
                      todo: ref,
                      action: editing === '延后' ? 'snooze' : 'followup',
                      date: get('date')
                    })
                  if (editing === '转交')
                    void change({ todo: ref, action: 'wait', person: get('email') })
                  if (editing === '合并')
                    void change({
                      todo: ref,
                      action: 'merge',
                      other: version(list.find((i) => i.id === get('id'))!)
                    })
                  if (editing === '拆分')
                    void change({
                      todo: ref,
                      action: 'split',
                      parts: [0, 1].map((i) => ({
                        title: get('title' + i),
                        indices: [+get('e' + i)],
                        due: get('date' + i) || undefined
                      }))
                    })
                }}
              >
                {editing === '编辑' ? (
                  <>
                    <input name="title" required defaultValue={v.title} aria-label="事项名称" />
                    <select name="priority" defaultValue={v.priority} aria-label="优先级">
                      <option value="normal">普通</option>
                      <option value="important">重要</option>
                      <option value="urgent">紧急</option>
                    </select>
                    <label>
                      截止 <input name="due" type="date" defaultValue={dates.due?.localDate} />
                    </label>
                  </>
                ) : editing === '转交' ? (
                  <input required name="email" type="email" placeholder="等待对方的邮箱地址" />
                ) : editing === '合并' ? (
                  <select name="id" required aria-label="合并到同一事项">
                    {list.map((i) => (
                      <option value={i.id} key={i.id}>
                        {i.title}
                      </option>
                    ))}
                  </select>
                ) : editing === '拆分' ? (
                  [0, 1].map((i) => (
                    <div key={i}>
                      <input required name={'title' + i} placeholder={'行动 ' + (i + 1)} />
                      <select
                        name={'e' + i}
                        aria-label={'依据 ' + (i + 1)}
                        defaultValue={Math.min(v.evidence.length - 1, i)}
                      >
                        {v.evidence.map((e, k) => (
                          <option key={k} value={k}>
                            {e.quote.slice(0, 40)}
                          </option>
                        ))}
                      </select>
                      <input type="date" name={'date' + i} aria-label={'截止 ' + (i + 1)} />
                    </div>
                  ))
                ) : (
                  <input type="date" name="date" required aria-label="提醒日期" />
                )}
                <button className="work-primary">保存{editing}</button>
                <button type="button" onClick={() => edit('')}>
                  取消
                </button>
              </form>
            )}
          </div>
        )}
      </article>
    )
  }
  const first = b.sections[0]?.ids[0]
  const other = home
    ? [...briefs.values()].filter(
        (v) =>
          !v.items.length &&
          v.category === '通知' &&
          !b.items.some((i) =>
            i.evidence.some(
              (e) => e.source.accountId === v.source.accountId && e.source.id === v.source.id
            )
          )
      )
    : []
  return (
    <>
      {detail && (
        <div className="paper">
          <button
            onClick={() => {
              read(undefined)
              requestAnimationFrame(() => {
                if (pane.current) pane.current.scrollTop = top.current
              })
            }}
          >
            <ArrowLeft /> 返回{home ? '晨报' : '待办'}
          </button>
          <ReadingPane message={detail} />
        </div>
      )}
      <div
        hidden={!!detail}
        className="day-page"
        ref={pane}
        onScroll={(e) => localStorage.setItem(pageKey, String(e.currentTarget.scrollTop))}
      >
        <div className="work-head">
          <button onClick={exit} aria-label="返回邮件">
            <ArrowLeft />
          </button>
          <span>{home ? '今日晨报' : '待办跟踪'}</span>
          <button onClick={settings}>提醒设置</button>
          <button onClick={() => create(!newItem)}>
            <Plus />
            添加事项
          </button>
        </div>
        {newItem && (
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const form = new FormData(e.currentTarget)
              const r = await api.create({
                accountId: String(form.get('account')),
                title: String(form.get('text')),
                due: String(form.get('due') || '') || undefined
              })
              if (r.ok) {
                create(false)
                choose('pending')
                setFilter('')
                await reload()
              } else say('保存未完成，请检查账号')
            }}
          >
            <select aria-label="事项邮箱" name="account">
              {picker.map((a) => (
                <option value={a.accountId} key={a.accountId}>
                  {a.address}
                </option>
              ))}
            </select>
            <input name="text" autoFocus placeholder="需要处理什么？" maxLength={280} required />
            <input aria-label="截止日期" name="due" type="date" />
            <button className="work-primary">保存事项</button>
          </form>
        )}
        {home ? (
          <div className="day-hero">
            <div>
              <Sunrise />
              <h2>
                {new Date().toLocaleDateString('zh-CN', {
                  month: 'long',
                  day: 'numeric',
                  weekday: 'short'
                })}
              </h2>
            </div>
            <p>
              待处理 {info.pending}　今日截止 {info.today}　逾期 {info.late}　应跟进 {info.follow}
            </p>
            {!!first && (
              <button
                onClick={() => {
                  select(first)
                  edit('')
                  const row = document.getElementById('work-' + first)
                  const group = row?.closest('details')
                  if (group) group.open = true
                  row?.scrollIntoView({ block: 'center' })
                }}
              >
                开始处理 <ArrowRight />
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="work-tabs">
              {(Object.keys(tabs) as Task['status'][]).map((k) => (
                <button
                  key={k}
                  aria-pressed={k === tab}
                  onClick={() => {
                    choose(k)
                    setFilter('')
                    localStorage.setItem('todoTab', k)
                  }}
                >
                  {tabs[k]}
                </button>
              ))}
            </div>
            {tab === 'pending' && (
              <div className="work-filters">
                {[
                  ['', '全部'],
                  ['mine', '我的承诺'],
                  ['review', '待确认']
                ].map(([k, label]) => (
                  <button key={label} aria-pressed={k === filter} onClick={() => setFilter(k!)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {(b.incomplete || b.disabled) && (
          <p className="scope-note">
            {b.incomplete ? '部分邮箱尚未同步。' : ''}
            {b.disabled ? '部分邮箱未开启日常分析，仅列出已有事项。' : ''}
          </p>
        )}
        {note && <p role="status">{note}</p>}
        {home
          ? b.sections.map((s) => {
              const content = s.ids.map((id) => card(b.items.find((v) => v.id === id)!))
              return ['已自动完成', '重要动态', '等对方'].includes(s.name) ? (
                <details key={s.name}>
                  <summary>
                    {s.name} · {content.length}
                  </summary>
                  {content}
                </details>
              ) : (
                <section key={s.name}>
                  <h3>
                    {s.name} <small>{content.length}</small>
                  </h3>
                  {content}
                </section>
              )
            })
          : entries.map(card)}
        {!(home ? b.sections.length : entries.length) && (
          <div className="work-empty">
            <CalendarClock />
            <h3>{home ? '今天暂无需要处理的事项' : '这里还没有事项'}</h3>
            <p>可以手动添加，或在设置中开启本机日常分析。</p>
          </div>
        )}
        {!!other.length && (
          <details>
            <summary>其他邮件 · {other.length}</summary>
            {other.map((v) => (
              <button className="work-row" key={v.source.id} onClick={() => open(v.source)}>
                {v.title}
              </button>
            ))}
          </details>
        )}
        {home && b.target !== 'disabled' && (
          <div className="push-box">
            {preview ? (
              <>
                <p>{preview.targetLabel}</p>
                <p>{preview.redactedContent}</p>
                <button onClick={() => push('cancel')}>取消预览</button>
                <button onClick={() => push('push')}>确认模拟推送</button>
              </>
            ) : (
              <button onClick={() => push('preview')}>预览模拟推送</button>
            )}
          </div>
        )}
      </div>
    </>
  )
}

export function TaskSettings({ accounts }: { accounts: AccountView[] }) {
  const [b, set] = useState<Board>()
  const [id, pick] = useState('')
  const [report, note] = useState('')
  async function load() {
    const r = await api.digest({})
    if (r.ok) set(r.value)
  }
  useEffect(() => {
    void load()
  }, [])
  const item = b?.preferences.find((v) => v.accountId === id) ?? b?.preferences[0]
  if (!b || !item) return null
  return (
    <form
      className="task-settings"
      key={item.accountId + ':' + item.revision}
      onSubmit={async (e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const r = await api.configure({
          ...item,
          name: String(data.get('name')),
          mode: data.get('mode') as typeof item.mode,
          zone: String(data.get('zone')),
          disclose: data.has('allow')
        })
        const target = data.get('target') as Board['target']
        const good = r.ok && (target === b.target || (await api.configure({ target })).ok)
        note(good ? '已保存本机提醒设置' : '请核对时区或重新打开设置')
        await load()
        window.dispatchEvent(new Event('relay:tasks'))
      }}
    >
      <h3>待办与晨报</h3>
      <label>
        邮箱
        <select value={item.accountId} onChange={(e) => pick(e.target.value)}>
          {accounts
            .filter((a) => a.state === 'connected')
            .map((a) => (
              <option value={a.accountId} key={a.accountId}>
                {a.address}
              </option>
            ))}
        </select>
      </label>
      <label>
        我的称呼
        <input name="name" defaultValue={item.name} maxLength={48} />
      </label>
      <label>
        本地时区
        <input name="zone" required defaultValue={item.zone} />
      </label>
      <label>
        自动完成
        <select name="mode" defaultValue={item.mode}>
          <option value="simple">证据充分的简单事项</option>
          <option value="manual">全部由我确认</option>
          <option value="off">关闭</option>
        </select>
      </label>
      <label>
        模拟推送目标
        <select name="target" defaultValue={b.target}>
          <option value="disabled">关闭</option>
          <option value="desk">本机模拟 · 桌面</option>
          <option value="phone">本机模拟 · 手机</option>
        </select>
      </label>
      <label>
        <input type="checkbox" name="allow" defaultChecked={item.disclose} />
        允许该邮箱向本机模拟接收端推送脱敏计数
      </label>
      <p>仅手动预览并确认后提交。本机限制、敏感内容和未核实来源始终排除。</p>
      <button>保存提醒设置</button>
      <p role="status">{report}</p>
    </form>
  )
}
