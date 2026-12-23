import { LanguageSettings } from './languages'
import { useState, useEffect } from 'react'
import {
  Check,
  ChevronRight,
  Plus,
  NotebookText,
  Gauge,
  Pencil,
  History,
  Trash2,
  LockKeyhole
} from 'lucide-react'
import {
  labels,
  type Note,
  type Usage,
  type Entry,
  type Change,
  type Preferences
} from '../../shared/ai'
import type {
  AccountView,
  Detail,
  Revision,
  MemoryTransfer
} from '../../../docs/v1.4/contracts/mail-api'
import './ai.css'
type Props = { accounts: AccountView[]; detail?: Detail; memory?: boolean }
const api = window.mailApi
const money = (v: number) =>
  '¥' + (v / 1e6).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const capNames = {
  day: '每天',
  month: '每月',
  single: '单次',
  initial: '首次批处理',
  manualReserve: '主动操作预留'
}
const scopeNames = {
  account: '此邮箱',
  global: '所有邮箱',
  contact: '指定联系人',
  project: '指定项目',
  session: '当前会话'
}
const stateNames = {
  pending: '待确认',
  confirmed: '已确认',
  suspended: '来源不可用',
  expired: '已失效',
  rejected: '已拒绝',
  deleted: '已删除'
}
const originNames = { user: '手动添加', import: '加密副本', behavior: '操作建议', mail: '来自邮件' }
const categories = Object.keys(labels) as (keyof typeof labels)[]
export function AiSettings({ accounts, detail, memory }: Props) {
  const [a, choose] = useState(detail?.accountId ?? accounts[0]?.accountId)
  if (!a) return <p>请先添加一个模拟邮箱。</p>
  return (
    <div className="ai-pane">
      <div className="ai-line">
        <h3>
          {memory ? (
            <>
              <NotebookText />
              本机记忆
            </>
          ) : (
            <>
              <Gauge />
              用量与预算
            </>
          )}
        </h3>
        <select aria-label="查看邮箱" value={a} onChange={(e) => choose(e.target.value)}>
          {accounts.map((v) => (
            <option key={v.accountId} value={v.accountId}>
              {v.address}
            </option>
          ))}
        </select>
      </div>
      {memory ? (
        <MemoryPanel key={a} accountId={a} detail={detail?.accountId === a ? detail : undefined} />
      ) : (
        <UsagePanel key={a} accountId={a} />
      )}
    </div>
  )
}
function UsagePanel({ accountId }: { accountId: string }) {
  const [data, set] = useState<Usage>()
  const [message, notify] = useState('')
  const [busy, working] = useState(false)
  const [days, period] = useState(30)
  async function refresh() {
    const end = Date.now() + 1
    const r = await api.ai.usage({ accountId, start: end - days * 86400000, end })
    if (r.ok) set(r.value)
    else notify(r.error.reason)
  }
  useEffect(() => {
    void refresh()
  }, [days])
  async function run(caps?: Usage['caps']) {
    working(true)
    try {
      const r = caps ? await api.ai.limits(caps) : await api.ai.probe({ accountId })
      notify(r.ok ? (caps ? '预算已保存' : '本机模拟通过，未使用邮箱内容') : r.error.reason)
      await refresh()
    } finally {
      working(false)
    }
  }
  return (
    <>
      <LanguageSettings accountId={accountId} />
      <p>真实模型未接入。这里使用本机合成样本核对预算，不会产生实际费用。</p>
      {data && (
        <>
          {data.reviewAt !== null && (
            <p className="ai-warn">
              恢复点账务待核 · {new Date(data.reviewAt).toLocaleString()}，付费调用已暂停。
            </p>
          )}
          <div className="ai-totals">
            {(['day', 'month'] as const).map((k) => (
              <div key={k}>
                {k === 'day' ? '今日' : '本月'} · 全部邮箱
                <strong>
                  {money(data[k])} <small>/ {money(data.caps[k])}</small>
                </strong>
                <progress max={Math.max(1, data.caps[k])} value={data[k]} />
              </div>
            ))}
          </div>
          <details>
            <summary>
              <ChevronRight />
              调整全局预算
            </summary>
            <form
              className="ai-form"
              onSubmit={(e) => {
                e.preventDefault()
                const form = new FormData(e.currentTarget)
                const caps = { ...data.caps }
                for (const k of Object.keys(caps) as (keyof typeof caps)[])
                  caps[k] = Math.round(Number(form.get(k)) * 1e6)
                void run(caps)
              }}
            >
              {(Object.keys(capNames) as (keyof typeof capNames)[]).map((k) => (
                <label key={k}>
                  {capNames[k]}（元）
                  <input
                    name={k}
                    type="number"
                    required
                    min={0}
                    max={1000000}
                    step="0.000001"
                    defaultValue={data.caps[k] / 1e6}
                  />
                </label>
              ))}
              <button disabled={busy} className="ai-primary">
                保存预算
              </button>
            </form>
          </details>
          <div className="ai-line">
            <b>当前邮箱 · 模拟用量</b>
            <select aria-label="用量范围" value={days} onChange={(e) => period(+e.target.value)}>
              {[7, 30, 90].map((n) => (
                <option key={n} value={n}>
                  近 {n} 天
                </option>
              ))}
            </select>
          </div>
          {data.rows.length === 0 ? (
            <p>暂无模拟用量</p>
          ) : (
            data.rows.map((r, i) => (
              <div className="ai-line" key={i}>
                <span>
                  {r.day} · {r.kind === 'analysis' ? '日常分析' : r.kind} · {r.model}
                </span>
                <span>
                  {r.count} 次　{money(r.cost)}
                  {r.unknown ? ' · ' + r.unknown + ' 待核' : ''}
                </span>
              </div>
            ))
          )}
          <p>按 UTC 统计，包含在途和待核预留。清除账号后保留当期匿名合计。</p>
          <button disabled={busy} className="ai-secondary" onClick={() => void run()}>
            运行模拟检查
          </button>
        </>
      )}
      <p role="status">{message}</p>
    </>
  )
}
const blank: Entry = { category: 'term', scope: 'account', text: '', name: '', localOnly: true }
const ref = ({ id, revision }: Revision) => ({ id, revision })
function MemoryPanel({ accountId, detail }: { accountId: string; detail?: Detail }) {
  const [records, set] = useState<{ items: Note[]; revision: number; prefs: Preferences }>()
  const [entry, edit] = useState<Entry>()
  const [current, focus] = useState<Note>()
  const [versions, history] = useState<Note[]>([])
  const [limits, restrict] = useState({ noRead: false, noWrite: false, temporary: false })
  const [preview, show] = useState<Note[]>()
  const [plan, stage] = useState<MemoryTransfer>()
  const [message, notify] = useState('')
  const [busy, working] = useState(false)
  async function refresh(messageAfterRead?: string) {
    const r = await api.memory.list({ accountId })
    if (!r.ok) return notify(r.error.reason)
    set(r.value)
    if (messageAfterRead) notify(messageAfterRead)
  }
  useEffect(() => {
    void refresh()
  }, [])
  function reset() {
    show(undefined)
    edit(undefined)
    focus(undefined)
    history([])
    stage(undefined)
  }
  async function preferences(prefs: Preferences) {
    if (!records) return
    working(true)
    notify('')
    try {
      const r = await api.memory.preferences({ accountId, prefs, revision: records.revision })
      reset()
      if (r.ok) window.dispatchEvent(new Event('relay:language'))
      await refresh(r.ok ? '使用范围已更新' : r.error.reason)
    } finally {
      working(false)
    }
  }
  async function update(change: Change) {
    working(true)
    try {
      const r = await api.memory.change({ ...limits, ...change })
      if (!r.ok) {
        notify(
          r.error.code === 'POLICY'
            ? '请检查来源、记忆范围和授权。重要结论需要有效证据。'
            : r.error.reason
        )
        return
      }
      reset()
      window.dispatchEvent(new Event('relay:language'))
      notify(r.value.state === 'pending' ? '已列为待确认，不会自动使用' : stateNames[r.value.state])
      await refresh()
    } finally {
      working(false)
    }
  }
  async function transfer(mode: 'export' | 'restore' | 'apply') {
    working(true)
    try {
      const r =
        mode === 'apply'
          ? await api.memory.apply({ accountId, planId: plan!.planId! })
          : await api.memory.transfer({ accountId, mode })
      reset()
      if (!r.ok) {
        notify(
          r.error.code === 'CANCELLED'
            ? '已取消'
            : '操作未完成。请检查恢复密钥、所属邮箱和文件，导出时请选择两个新文件。'
        )
        return
      }
      if (mode === 'apply') window.dispatchEvent(new Event('relay:language'))
      if (mode === 'restore') stage(r.value)
      notify(
        mode === 'export'
          ? '已导出 ' + r.value.count + ' 条，请分开保管副本与密钥'
          : mode === 'apply'
            ? '已恢复 ' + r.value.count + ' 条，确认后方可使用'
            : ''
      )
      await refresh()
    } finally {
      working(false)
    }
  }
  if (!records) return <p>{message || '正在读取…'}</p>
  return (
    <>
      <p>保存在本机加密库中。仅使用已确认且来源有效的记忆。</p>
      <fieldset disabled={busy}>
        <details>
          <summary>
            <ChevronRight />
            使用范围与本次预览
          </summary>
          <label>
            <input
              type="checkbox"
              checked={records.prefs.memory}
              onChange={(e) => void preferences({ ...records.prefs, memory: e.target.checked })}
            />
            此邮箱使用本机记忆
          </label>
          <div className="ai-options">
            {categories.map((k) => {
              const off = records.prefs.disabledMemory
              return (
                <label key={k}>
                  <input
                    type="checkbox"
                    disabled={!records.prefs.memory}
                    checked={records.prefs.memory && !off.includes(k)}
                    onChange={(e) =>
                      void preferences({
                        ...records.prefs,
                        disabledMemory: e.target.checked ? off.filter((v) => v !== k) : [...off, k]
                      })
                    }
                  />
                  {labels[k]}
                </label>
              )
            })}
          </div>
          <p>以下选择只用于这次本机预览，关闭面板后重置。临时模式不会写入长期记忆。</p>
          <div className="ai-options">
            {(['noRead', 'noWrite', 'temporary'] as const).map((k, i) => (
              <label key={k}>
                <input
                  type="checkbox"
                  checked={limits[k] || (k === 'noWrite' && limits.temporary)}
                  disabled={k === 'noWrite' && limits.temporary}
                  onChange={(e) => {
                    reset()
                    restrict({ ...limits, [k]: e.target.checked })
                    notify('')
                  }}
                />
                {['本次禁读', '本次禁写', '临时模式'][i]}
              </label>
            ))}
          </div>
          <button
            className="ai-secondary"
            onClick={async () => {
              const r = await api.memory.preview({
                accountId,
                ...limits,
                session: '本次使用',
                ...(detail ? { source: ref(detail) } : {})
              })
              if (r.ok) show(r.value)
              else notify('请重新打开原邮件并检查权限')
            }}
          >
            预览使用的记忆
          </button>
          {preview && (
            <div className="ai-history">
              <b>本次可用 {preview.length} 条</b>
              {preview.map((n) => (
                <span key={n.id}>
                  {labels[n.category]} · {n.text}
                </span>
              ))}
            </div>
          )}
        </details>
        <fieldset disabled={limits.noWrite || limits.temporary}>
          <div className="ai-line">
            <b>{records.items.length} 条记忆</b>
            <button
              className="ai-primary"
              disabled={!records.prefs.memory}
              onClick={() => {
                reset()
                notify('')
                edit(blank)
              }}
            >
              <Plus />
              添加记忆
            </button>
          </div>
          {entry && (
            <form
              className="ai-edit"
              onSubmit={(e) => {
                e.preventDefault()
                void update(
                  current
                    ? { accountId, action: 'correct', target: ref(current), text: entry.text }
                    : { accountId, action: 'save', item: entry }
                )
              }}
            >
              {!current && (
                <>
                  <div className="ai-line">
                    <select
                      aria-label="记忆类别"
                      value={entry.category}
                      onChange={(e) => {
                        const category = e.target.value as Entry['category']
                        const scope =
                          category === 'project' || category === 'contact' || category === 'session'
                            ? category
                            : 'account'
                        edit({ ...entry, category, scope, name: scope === 'session' ? '本次使用' : '' })
                      }}
                    >
                      {categories.map((k) => (
                        <option key={k} value={k}>
                          {labels[k]}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="适用范围"
                      value={entry.scope}
                      onChange={(e) =>
                        edit({
                          ...entry,
                          scope: e.target.value as Entry['scope'],
                          name: '',
                          source: undefined
                        })
                      }
                    >
                      {(Object.keys(scopeNames) as Entry['scope'][])
                        .filter((s) =>
                          entry.category === 'session'
                            ? s === 'session'
                            : entry.category === 'project'
                              ? s === 'project'
                              : entry.category === 'contact'
                                ? ['contact', 'project'].includes(s)
                                : s !== 'session' &&
                                  (s !== 'global' ||
                                    entry.category === 'style' ||
                                    entry.category === 'term')
                        )
                        .map((k) => (
                          <option key={k} value={k}>
                            {scopeNames[k]}
                          </option>
                        ))}
                    </select>
                  </div>
                  {['project', 'contact'].includes(entry.scope) && (
                    <input
                      aria-label="范围名称"
                      required
                      maxLength={128}
                      value={entry.name}
                      placeholder={entry.scope === 'contact' ? '联系人邮箱地址' : '项目名称'}
                      onChange={(e) => edit({ ...entry, name: e.target.value })}
                    />
                  )}
                  {detail && entry.scope !== 'global' && (
                    <label>
                      <input
                        type="checkbox"
                        checked={!!entry.source}
                        onChange={(e) =>
                          edit({ ...entry, source: e.target.checked ? ref(detail) : undefined })
                        }
                      />
                      依据当前邮件 · {detail.subject}
                    </label>
                  )}
                </>
              )}
              <input
                aria-label="记忆内容"
                required
                maxLength={1000}
                autoFocus
                placeholder="例如，RFI 统一译为技术澄清单"
                value={entry.text}
                onChange={(e) => edit({ ...entry, text: e.target.value })}
              />
              <div className="ai-actions">
                <button type="button" onClick={reset}>
                  取消
                </button>
                <button className="ai-primary">保存记忆</button>
              </div>
            </form>
          )}
          {!records.items.length && !entry && (
            <p className="ai-empty">暂无记忆。可添加术语、称呼或写作偏好。</p>
          )}
          {records.items.map((n) => {
            const target = ref(n)
            const act = (action: 'expire' | 'confirm' | 'delete' | 'reject') =>
              void update({ accountId, target, action })
            return (
              <div className="ai-note" key={n.id}>
                <div className="ai-line">
                  <small>
                    {labels[n.category]}　·　{n.name || scopeNames[n.scope]}　·　v{n.revision}
                  </small>
                  <small className={n.state === 'confirmed' ? '' : 'ai-warn'}>
                    {stateNames[n.state]}
                  </small>
                </div>
                <div className="ai-line">
                  <span>{n.text}</span>
                  <div className="ai-actions">
                    {n.state === 'pending' && (
                      <>
                        <button onClick={() => act('confirm')}>
                          <Check />
                          确认
                        </button>
                        <button onClick={() => act('reject')}>拒绝</button>
                      </>
                    )}
                    {n.state !== 'suspended' && n.state !== 'expired' && (
                      <button
                        aria-label="修改记忆"
                        title="修改"
                        onClick={() => {
                          reset()
                          focus(n)
                          edit(n)
                        }}
                      >
                        <Pencil />
                      </button>
                    )}
                    <button
                      aria-label="来源及版本"
                      title="来源及版本"
                      onClick={async () => {
                        if (versions[0]?.id === n.id) {
                          history([])
                          return
                        }
                        const r = await api.memory.history({ accountId, id: n.id })
                        if (r.ok) history(r.value)
                      }}
                    >
                      <History />
                    </button>
                    <button aria-label="删除记忆" title="删除" onClick={() => act('delete')}>
                      <Trash2 />
                    </button>
                  </div>
                </div>
                {versions[0]?.id === n.id && (
                  <div className="ai-history">
                    <small>
                      {originNames[n.origin]} · {n.localOnly ? '仅本机' : '遵循来源权限'}
                      {n.source ? ' · 邮件 ' + n.source.id + ' v' + n.source.revision : ''}
                    </small>
                    {versions.map((v) => (
                      <div key={v.revision} className="ai-line">
                        <span>
                          v{v.revision}　{v.text}
                        </span>
                        {v.revision !== n.revision && v.state === 'confirmed' && (
                          <button
                            onClick={() =>
                              void update({ accountId, action: 'rollback', target, to: v.revision })
                            }
                          >
                            回到此版
                          </button>
                        )}
                      </div>
                    ))}
                    {n.state === 'confirmed' && <button onClick={() => act('expire')}>标为失效</button>}
                  </div>
                )}
              </div>
            )
          })}
          <details>
            <summary>
              <ChevronRight />
              加密导出与恢复
            </summary>
            <p>仅导出有效的长期记忆。请把密钥与副本分开保管，恢复时需要同时提供两者。</p>
            <div className="ai-actions">
              <button className="ai-secondary" onClick={() => void transfer('export')}>
                <LockKeyhole />
                加密导出
              </button>
              <button className="ai-secondary" onClick={() => void transfer('restore')}>
                预览恢复
              </button>
            </div>
            {plan && (
              <div className="ai-line">
                <span>
                  可恢复 {plan.count} 条，跳过 {plan.skipped} 条。不会覆盖已有内容。
                </span>
                <button
                  className="ai-primary"
                  disabled={!plan.count}
                  onClick={() => void transfer('apply')}
                >
                  导入待确认
                </button>
              </div>
            )}
          </details>
        </fieldset>
      </fieldset>
      <p role="status">{message}</p>
    </>
  )
}
