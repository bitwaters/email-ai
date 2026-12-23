import { useEffect, useRef, useState } from 'react'
import type { AccountView, Message } from '../../../docs/v1.4/contracts/mail-api'
import type { Estimate, Range, Status, Report, Preview, Saved } from '../../shared/search'
const api = window.mailApi.search
const currency = (n: number) => '¥' + (n / 1e6).toFixed(6)
const size = (n: number) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n.toLocaleString() + ' B')
const phases = {
  off: '未授权 · 已关闭',
  ready: '已有索引',
  running: '索引中',
  paused: '已暂停',
  complete: '建库完成',
  cancelled: '已取消',
  error: '需要核对'
}
type Props = {
  accounts: AccountView[]
  value: Saved['query']
  items: Message[]
  open: (m: Message) => void
  changed: () => void
}
function VectorPanel({ accounts, changed }: Props) {
  const [accountId, select] = useState(accounts[0]?.accountId ?? '')
  const [model, choose] = useState<Range['model']>('device')
  const [mode, setMode] = useState<Range['mode']>('balanced')
  const [parts, setParts] = useState<Range['parts']>('demand')
  const [after, date] = useState('')
  const [before, end] = useState('')
  const [folderId, folder] = useState('')
  const [folders, list] = useState<{ name: string; id: string }[]>([])
  const [status, progress] = useState<Status>()
  const [quote, show] = useState<Estimate>()
  const [error, say] = useState('')
  const [pending, wait] = useState(false)
  const [files, showFiles] = useState<{ id: string; name: string }[]>([])
  const [selected, check] = useState<string[]>([])
  useEffect(() => {
    let live = true
    const poll = async () => {
      const r = await api.manage({ accountId, action: 'status' })
      if (live && r.ok) progress(r.value)
    }
    void poll()
    void window.mailApi.accounts.folders({ accountId }).then((r) => {
      if (live && r.ok) list(r.value)
    })
    const timer = setInterval(poll, 750)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [accountId])
  useEffect(() => {
    let live = true
    if (parts === 'selected')
      void api.parts({ accountId }).then((r) => {
        if (live && r.ok) showFiles(r.value)
      })
    return () => {
      live = false
    }
  }, [accountId, parts])
  useEffect(() => {
    show(undefined)
    say('')
  }, [accountId, model, mode, parts, selected, after, before, folderId])
  async function estimate() {
    wait(true)
    say('')
    show(undefined)
    const r = await api.estimate({
      accountId,
      model,
      mode,
      parts,
      selected: parts === 'selected' && selected.length ? selected : undefined,
      ...(mode === 'custom'
        ? {
            after: after ? Date.parse(after + 'T00:00:00') : undefined,
            before: before ? Date.parse(before + 'T00:00:00') : undefined,
            folderId: folderId || undefined
          }
        : {})
    })
    wait(false)
    if (r.ok) show(r.value)
    else
      say(
        r.error.code === 'POLICY'
          ? '请先在「设置 · AI 与翻译」启用本机模拟模型。云端未授权时不可用。'
          : r.error.code === 'INPUT'
            ? '请先限定日期、目录或附件范围'
            : r.error.reason
      )
  }
  async function action(a: 'start' | 'pause' | 'cancel' | 'resume' | 'clear') {
    wait(true)
    say('')
    const r = await api.manage({ accountId, action: a, model, estimateId: quote?.estimateId })
    wait(false)
    if (!r.ok) return say(r.error.reason)
    progress(r.value)
    show(undefined)
  }
  const busy = status?.phase === 'running' || status?.phase === 'paused'
  return (
    <>
      <h2>语义索引</h2>
      <p>每个邮箱单独授权。只使用模拟模型，附件默认不建向量。</p>
      <fieldset disabled={pending || busy} className="vector-form">
        <label>
          邮箱
          <select
            value={accountId}
            onChange={(e) => {
              select(e.target.value)
              progress(undefined)
              check([])
              showFiles([])
              folder('')
            }}
          >
            {accounts.map((a) => (
              <option value={a.accountId} key={a.accountId}>
                {a.address}
              </option>
            ))}
          </select>
        </label>
        <label>
          模型
          <select value={model} onChange={(e) => choose(e.target.value as Range['model'])}>
            <option value="device">本机 A · 256 维</option>
            <option value="device-b">本机 B · 384 维</option>
            <option value="embed">云端模拟 · 512 维</option>
          </select>
        </label>
        <label>
          邮件范围
          <select value={mode} onChange={(e) => setMode(e.target.value as Range['mode'])}>
            <option value="off">关闭</option>
            <option value="economy">节省 · 标题</option>
            <option value="balanced">平衡</option>
            <option value="full">完整</option>
            <option value="custom">自定义</option>
          </select>
        </label>
        <label>
          附件范围
          <select value={parts} onChange={(e) => setParts(e.target.value as Range['parts'])}>
            <option value="demand">按需 · 暂不加入</option>
            <option value="selected">指定附件</option>
            <option value="all">全部获准附件</option>
          </select>
        </label>
        {mode === 'custom' && (
          <>
            <label>
              从<input type="date" value={after} onChange={(e) => date(e.target.value)} />
            </label>
            <label>
              早于
              <input type="date" value={before} onChange={(e) => end(e.target.value)} />
            </label>
            <label>
              文件夹
              <select value={folderId} onChange={(e) => folder(e.target.value)}>
                <option value="">不限</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {parts === 'selected' &&
          (!files.length ? (
            <p>暂无可用电子附件</p>
          ) : (
            files.map((f) => (
              <label key={f.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(f.id)}
                  onChange={(e) =>
                    check(e.target.checked ? [...selected, f.id] : selected.filter((s) => s !== f.id))
                  }
                />
                {f.name}
              </label>
            ))
          ))}
      </fieldset>
      <p role="status">
        {status && (
          <>
            {phases[status.phase]} · {status.space} {status.done}/{status.total} {status.reason} ·
            模拟用量 {currency(status.micro)}
          </>
        )}
      </p>
      {quote && (
        <div className="estimate">
          <strong>
            {quote.messages} 封 · {quote.blocks} 块 · 去重后 {quote.unique} 块 · 新建 {quote.remaining}{' '}
            块
          </strong>
          <p>
            跳过 {quote.skipped} 封 · {quote.dimensions} 维 · 向量 {size(quote.bytes)} · 附加开销约{' '}
            {size(quote.overhead)} · 可用 {size(quote.free)}
          </p>
          <p>
            模拟输入 {quote.tokens} 单位 × {quote.price} 微元 · 含请求开销上限 {currency(quote.micro)} ·
            可用预算 {currency(quote.budget)}
          </p>
          {quote.damaged && <p>向量库损坏。请先清理所选索引，再估算。</p>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        {busy ? (
          <>
            <button
              disabled={pending}
              onClick={() => action(status.phase === 'running' ? 'pause' : 'resume')}
            >
              {status.phase === 'running' ? '暂停' : '续建'}
            </button>
            <button onClick={() => action('cancel')}>取消建库</button>
          </>
        ) : (
          <>
            <button disabled={pending} onClick={() => action('clear')}>
              清理所选索引
            </button>
            <button disabled={pending} onClick={estimate}>
              {pending ? '处理中…' : '估算费用和空间'}
            </button>
            {quote && !quote.damaged && (
              <button className="primary" disabled={pending} onClick={() => action('start')}>
                {mode === 'off' ? '确认关闭' : '授权并建库'}
              </button>
            )}
            {status?.phase === 'complete' && (
              <button className="primary" onClick={changed}>
                刷新结果
              </button>
            )}
          </>
        )}
      </footer>
    </>
  )
}
function Story({ items, value, open }: Props) {
  const [scope, select] = useState<'results' | 'selection' | 'related'>('results')
  const [picked, pick] = useState(new Set<string>())
  const [preview, show] = useState<Preview>()
  const [report, display] = useState<Report>()
  const [error, say] = useState('')
  const key = (m: Message) => m.accountId + ':' + m.id
  const selected = scope === 'selection' ? items.filter((m) => picked.has(key(m))) : items
  const id = useRef(0)
  function reset() {
    id.current++
    display(undefined)
    show(undefined)
    say('')
  }
  async function estimate() {
    reset()
    const n = id.current
    const r = await api.preview({
      scope,
      accountIds: value.accountIds,
      sources: selected.map(({ accountId, id, revision }) => ({ accountId, id, revision }))
    })
    if (n === id.current) r.ok ? show(r.value) : say(r.error.reason)
  }
  async function run() {
    if (!preview) return
    const n = ++id.current
    const r = await api.timeline({ planId: preview.planId })
    if (n === id.current) {
      show(undefined)
      if (r.ok) display(r.value)
      else say('范围已变化，请重新估算')
    }
  }
  return (
    <>
      <h2>梳理往来</h2>
      <p>只核对本机可访问的原件，不会对外披露内容。</p>
      <select
        aria-label="梳理范围"
        value={scope}
        onChange={(e) => {
          select(e.target.value as typeof scope)
          reset()
        }}
      >
        <option value="results">当前页结果 · {items.length} 封</option>
        <option value="selection">指定邮件</option>
        <option value="related">扩展至所选邮箱内的关联邮件</option>
      </select>
      {scope === 'related' && <p>沿会话与编号核对，每个邮箱查看最近 500 封，最多纳入 200 封。</p>}
      {scope === 'selection' && (
        <div className="pick-mails">
          {items.map((m) => (
            <label key={key(m)}>
              <input
                type="checkbox"
                checked={picked.has(key(m))}
                onChange={() => {
                  const x = new Set(picked)
                  x.has(key(m)) ? x.delete(key(m)) : x.add(key(m))
                  pick(x)
                  reset()
                }}
              />
              {m.subject}
            </label>
          ))}
        </div>
      )}
      <footer>
        <button disabled={!selected.length} onClick={estimate}>
          核对范围
        </button>
        {preview && (
          <>
            <span>
              {preview.accounts} 个邮箱 · {preview.messages} 封 · 已略过 {preview.omitted} 封{' '}
              {preview.truncated ? '· 部分覆盖' : ''} · ¥0
            </span>
            <button className="primary" disabled={!preview.messages} onClick={run}>
              生成时间线
            </button>
          </>
        )}
      </footer>
      {preview && !preview.messages && <p>请核对 AI 与翻译设置和原件权限。</p>}
      {error && <p>{error}</p>}
      {report && (
        <>
          <div className="estimate">
            {report.conclusions.map((c) => (
              <button key={c.citation + c.text} onClick={() => open(report.events[c.citation]!.source)}>
                {c.text} ↗
              </button>
            ))}
            {report.open.map((x) => (
              <p key={x}>{x}</p>
            ))}
          </div>
          <p>相关人员 · {report.people.join('、')}</p>
          <ol>
            {report.events.map((e, i) => (
              <li key={i}>
                <button onClick={() => open(e.source)}>
                  <small>
                    {new Date(e.at).toLocaleString('zh-CN', {
                      hour12: false,
                      dateStyle: 'medium',
                      timeStyle: 'short'
                    })}{' '}
                    · {e.source.from.address} · {e.locator}
                  </small>
                  <strong>{e.event} ↗</strong>
                  {e.quote}
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  )
}
export function SearchActions(props: Props) {
  const [panel, show] = useState<'vector' | 'story'>()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (panel) dialog.current?.showModal()
  }, [panel])
  return (
    <>
      <div className="search-tools">
        <button onClick={() => show('vector')}>语义索引</button>
        <button disabled={!props.items.length} onClick={() => show('story')}>
          梳理往来
        </button>
      </div>
      {panel && (
        <dialog className="find-dialog" ref={dialog} onClose={() => show(undefined)}>
          <button className="exit" onClick={() => dialog.current?.close()}>
            关闭
          </button>
          {panel === 'story' ? (
            <Story
              {...props}
              open={(m) => {
                dialog.current?.close()
                props.open(m)
              }}
            />
          ) : (
            <VectorPanel
              {...props}
              changed={() => {
                dialog.current?.close()
                props.changed()
              }}
            />
          )}
        </dialog>
      )}
    </>
  )
}
