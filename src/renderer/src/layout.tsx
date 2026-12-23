import { Drive, Restore } from './recovery'
import { TaskSettings } from './tasks'
import { AiSettings } from './ai'
import type { AccountView, Detail } from '../../../docs/v1.4/contracts/mail-api'
import { useEffect, useState, type ReactNode } from 'react'
import { Check, ShieldCheck, Tag, Trash2, Plus } from 'lucide-react'
import type { Category } from '../../shared/categories'

export function useColumn(name: 'sidebar' | 'list', initial: number, min: number, max: number) {
  const store = 'width.' + name
  const clamp = (n: number) => Math.min(max, Math.max(min, n))
  const [size, set] = useState(() => clamp(Number(localStorage.getItem(store)) || initial))
  function move(n: number) {
    const next = clamp(Math.round(n))
    set(next)
    localStorage.setItem(store, String(next))
  }
  const divider = (
    <div
      className={'divider ' + name + '-divider'}
      role="separator"
      tabIndex={0}
      aria-label={name === 'sidebar' ? '调整侧栏宽度' : '调整列表宽度'}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      onDoubleClick={() => move(initial)}
      onKeyDown={(e) => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault()
          e.stopPropagation()
          move(size + (e.key === 'ArrowLeft' ? -8 : 8))
        }
      }}
      onPointerDown={(e) => {
        const target = e.currentTarget
        const start = e.clientX
        target.setPointerCapture(e.pointerId)
        target.onpointermove = (ev) => move(size + ev.clientX - start)
        target.onlostpointercapture = () => {
          target.onpointermove = null
        }
      }}
    />
  )
  return { size, divider }
}

export function useCategories() {
  const [revision, version] = useState(0)
  const [categories, save] = useState<Category[]>([])
  const [draft, edit] = useState<Category[]>([])
  const [status, show] = useState('')
  useEffect(() => {
    void window.mailApi.settings.get({ area: 'rules' }).then((r) => {
      if (!r.ok) {
        show(r.error.reason)
        return
      }
      const rows = r.value.data.categories as Category[]
      save(rows)
      edit(rows)
      version(r.value.revision)
    })
  }, [])
  function change(id: string, data: Partial<Category>) {
    edit((current) => current.map((row) => (row.id === id ? { ...row, ...data } : row)))
    show('')
  }
  const panel = (
    <form
      className="category-fields"
      onSubmit={async (e) => {
        e.preventDefault()
        const rows = draft.map((r) => ({ ...r, name: r.name.trim(), contains: r.contains.trim() }))
        const r = await window.mailApi.settings.update({
          area: 'rules',
          revision,
          patch: { categories: rows }
        })
        if (!r.ok) {
          show('分类未保存，请检查设置后重试')
          return
        }
        save(rows)
        edit(rows)
        version(r.value.revision)
        show('分类已保存')
      }}
    >
      <p>按发件人、主题或已下载正文中的关键词筛选。分类仅在本机生效。</p>
      {draft.map((r) => (
        <div key={r.id}>
          <Tag />
          <input
            placeholder="分类名称"
            aria-label="分类名称"
            required
            maxLength={32}
            value={r.name}
            onChange={(e) => change(r.id, { name: e.target.value })}
          />
          <input
            placeholder="包含关键词"
            aria-label="包含关键词"
            required
            maxLength={32}
            value={r.contains}
            onChange={(e) => change(r.id, { contains: e.target.value })}
          />
          <button
            type="button"
            aria-label="移除分类"
            onClick={() => {
              edit(draft.filter((row) => row.id !== r.id))
              show('')
            }}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      <div>
        <button
          type="button"
          disabled={draft.length >= 30}
          onClick={() => {
            edit([...draft, { id: crypto.randomUUID(), name: '', contains: '' }])
            show('')
          }}
        >
          <Plus />
          新增分类
        </button>
        <button type="submit">
          <Check />
          保存分类
        </button>
      </div>
      <p role="status">{status}</p>
    </form>
  )
  return { categories, panel, revision }
}
export function SettingsPanel({
  accounts,
  detail,
  accountPanel,
  rulePanel,
  delay,
  setDelay,
  version,
  initial
}: {
  accounts: AccountView[]
  detail?: Detail
  accountPanel: ReactNode
  rulePanel: ReactNode
  delay: number
  setDelay: (n: number) => void
  version: string
  initial: string
}) {
  const [section, choose] = useState(initial)
  const [events, setEvents] = useState<string[]>([])
  useEffect(() => {
    if (section === '隐私与安全')
      void window.mailApi.settings.security({ action: 'events' }).then((result) => {
        if (result.ok)
          setEvents(
            (result.value.items as { at: number; kind: string }[]).map(
              (e) =>
                new Date(Number(e.at)).toLocaleString('zh-CN') +
                ' · ' +
                (e.kind === 'quarantine' ? '隔离邮件' : e.kind === 'reviewed' ? '误报复核' : '附件检查')
            )
          )
      })
  }, [section])
  const panels: Record<string, ReactNode> = {
    常规设置: (
      <>
        <label className="delay">
          打开邮件后自动标为已读
          <select
            value={delay}
            onChange={(e) => {
              setDelay(+e.target.value)
              localStorage.setItem('readDelay', e.target.value)
            }}
          >
            <option value="2">持续可见 2 秒</option>
            <option value="5">持续可见 5 秒</option>
            <option value="0">关闭</option>
          </select>
        </label>
        <label className="delay">
          每天首次启动
          <select
            aria-label="每天首次启动"
            defaultValue={localStorage.getItem('taskHome') ?? 'today'}
            onChange={(e) => localStorage.setItem('taskHome', e.target.value)}
          >
            <option value="today">今日晨报</option>
            <option value="mail">收件箱</option>
            <option value="last">上次位置</option>
          </select>
        </label>
        <div className="key-help">
          <p>Ctrl / ⌘ + K　搜索所有邮箱</p>
          <p>J / K　下一封 / 上一封</p>
          <p>Esc　返回上一级</p>
        </div>
      </>
    ),
    邮箱账户: (
      <>
        <p className="sub">本地模拟 · 每个邮箱单独设置 AI</p>
        {accountPanel}
      </>
    ),
    'AI 与翻译': <AiSettings accounts={accounts} detail={detail} />,
    'AI 记忆': <AiSettings memory accounts={accounts} detail={detail} />,
    邮件规则: (
      <>
        {rulePanel}
        <TaskSettings accounts={accounts} />
      </>
    ),
    隐私与安全: (
      <>
        <h3>
          <ShieldCheck /> 安全记录
        </h3>
        <RecoveryPoints />
        <Drive />
        {events.length ? events.map((v, i) => <p key={i}>{v}</p>) : <p>暂无安全记录</p>}
      </>
    ),
    关于往来: (
      <>
        <h3>往来 · Relay　v{version}</h3>
        <p>个人多邮箱桌面客户端</p>
        <p>模拟开发版 · 仅使用本地合成资料</p>
      </>
    )
  }
  return (
    <div className="settings-grid">
      <aside>
        {Object.keys(panels).map((name) => (
          <button key={name} aria-current={name === section} onClick={() => choose(name)}>
            {name}
          </button>
        ))}
      </aside>
      <div>{panels[section]}</div>
    </div>
  )
}
function RecoveryPoints() {
  const [items, set] = useState<import('../../../docs/v1.4/contracts/mail-api').Backup[]>([])
  const [busy, working] = useState(false)
  const [message, display] = useState('')
  const api = window.mailApi.storage
  async function refresh() {
    const r = await api.backups()
    if (r.ok) set(r.value)
    else display('恢复点列表读取失败')
  }
  useEffect(() => {
    void refresh()
  }, [])
  async function run(id?: string) {
    working(true)
    display('')
    try {
      const r = id
        ? await api.verify({ id })
        : await api.backup({ mode: 'snapshot', includeVectors: false })
      display(
        r.ok ? (id ? '文件与引用校验通过' : '已创建恢复点') : '操作失败，请检查空间、密钥和文件完整性'
      )
      await refresh()
    } finally {
      working(false)
    }
  }
  return (
    <details className="recovery">
      <summary>本机恢复点</summary>
      <p>每日自动备份，保留最近 3 次。存放在本机，设备丢失后可能无法恢复。</p>
      <button disabled={busy} onClick={() => run()}>
        立即备份
      </button>
      <p role="status">{busy ? '正在检查文件…' : message}</p>
      {items.map((p) => (
        <div key={p.id}>
          {new Date(p.at).toLocaleString()}
          <p>{p.coverage.join(' · ')}</p>
          {p.verified && <Restore localId={p.id} />}
          {p.verified && (
            <button disabled={busy} onClick={() => run(p.id)}>
              验证恢复点
            </button>
          )}
        </div>
      ))}
    </details>
  )
}
