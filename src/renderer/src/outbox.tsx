import { draftView, type DraftView } from '../../shared/writing'
type Open = (draft: DraftView) => void
import { useEffect, useState } from 'react'
import type { Send } from '../../shared/delivery'
import type { AccountView } from '../../../docs/v1.4/contracts/mail-api'
const api = window.mailApi.outbox
const states = {
  undo: '等待发送',
  confirm: '需复核',
  offline: '等待联网',
  ready: '等待提交',
  submitting: '正在提交',
  accepted: '请求已接受',
  unknown: '待核实',
  partial: '逐人核实',
  failed: '未接受',
  cancelled: '已撤销'
}
const results = {
  pending: '等待',
  accepted: '已接受',
  unknown: '待核实',
  failed: '已拒绝',
  bounced: '已退信'
}
export function Outbox({ accounts, edit }: { accounts: AccountView[]; edit: Open }) {
  const [items, set] = useState<Send[]>([])
  const [error, warn] = useState('')
  useEffect(() => {
    let stopped = false
    async function refresh() {
      const r = await api.list({})
      if (!stopped && r.ok) set(r.value.items)
    }
    void refresh()
    const id = setInterval(() => void refresh(), 500)
    return () => {
      stopped = true
      clearInterval(id)
    }
  }, [])
  return (
    <div className="sending-list">
      {error && <p role="alert">{error}</p>}
      {!items.length && <p>暂无模拟发送记录</p>}
      {items.map((s) => (
        <Item
          key={s.id}
          s={s}
          edit={edit}
          account={accounts.find((a) => a.accountId === s.accountId)?.address}
          warn={warn}
        />
      ))}
    </div>
  )
}
const versionOf = ({ accountId, id, revision }: Send) => ({ accountId, id, revision })
function Item({
  s,
  account,
  warn,
  edit
}: {
  edit: Open
  s: Send
  account?: string
  warn: (v: string) => void
}) {
  const [selected, choose] = useState<string[]>([])
  async function retry() {
    const current = await api.get({ accountId: s.accountId, id: s.id })
    if (!current.ok || current.value.revision !== s.revision) return warn('状态已更新，请重试')
    const action =
      s.state === 'confirm'
        ? { action: 'resume' as const }
        : { action: 'retryFailed' as const, recipientAddresses: selected as [string, ...string[]] }
    const choice = { ...versionOf(s), ...action, intentId: crypto.randomUUID() }
    const auth = await window.mailApi.confirm({ purpose: 'resend', ...choice })
    if (!auth.ok) return
    const result = await api.confirm({ ...choice, ...auth.value })
    choose([])
    warn(result.ok ? '' : '无法继续，请检查身份、附件及逐人结果')
  }
  const unknown = s.results.some((r) => r.state === 'unknown')
  async function end() {
    const fresh = await api.get({ accountId: s.accountId, id: s.id })
    if (!fresh.ok || fresh.value.revision !== s.revision) return warn('结果有变化，请重新核对')
    const send = versionOf(s)
    const answer = await window.mailApi.confirm({ purpose: 'stopTracking', send })
    if (answer.ok && !(await api.stopTracking({ send, ...answer.value })).ok) warn('仍在保护未决结果')
  }
  async function copy() {
    const r = await api.redraft(versionOf(s))
    if (r.ok) edit(draftView.parse(r.value))
    else warn('无法另发，请核对最新草稿')
  }
  async function check() {
    const r = await (s.copyState === 'failed' ? api.repairCopy : api.reconcile)(versionOf(s))
    warn(r.ok ? '' : '暂无法核对，请检查连接与任务状态')
  }
  const remaining = Math.ceil((s.undoUntil - Date.now()) / 1000)
  async function cancel() {
    const r = await api.cancel(versionOf(s))
    warn(r.ok ? '' : '未能撤销，请核对最新状态')
  }
  return (
    <article>
      <div>
        <strong>{s.subject || '无主题'}</strong>
        <span>
          {states[s.state]}
          {s.state === 'undo' && remaining > 0 ? ' · ' + remaining + ' 秒' : ''}
        </span>
      </div>
      <small>
        {account} · v{s.draft.revision}
      </small>
      {s.results.map((r) => (
        <div key={r.address}>
          <label>
            {!s.superseded && !s.stoppedAt && s.retryable && r.state === 'failed' && (
              <input
                type="checkbox"
                checked={selected.includes(r.address)}
                onChange={(e) =>
                  choose(
                    e.target.checked ? [...selected, r.address] : selected.filter((a) => a !== r.address)
                  )
                }
              />
            )}{' '}
            {r.address}
          </label>
          <span>{results[r.state]}</span>
        </div>
      ))}
      {((s.state === 'undo' && remaining > 0) || ['offline', 'confirm'].includes(s.state)) && (
        <button onClick={cancel}>撤销回草稿</button>
      )}
      {!s.superseded && !s.stoppedAt && s.state === 'confirm' && (
        <button onClick={retry}>复核并继续</button>
      )}
      {!s.superseded && !s.stoppedAt && s.retryable && !!selected.length && (
        <button onClick={retry}>仅重试选中的失败地址</button>
      )}
      {['accepted', 'partial', 'failed', 'unknown'].includes(s.state) && (
        <>
          <p>
            副本 ·{' '}
            {
              {
                pending: '等待核对',
                saved: '已保存',
                failed: '保存失败',
                local: '仅本机',
                unknown: '待核实'
              }[s.copyState]
            }
          </p>
          {s.stoppedAt ? (
            <p>已永久停止追查，原结果保留</p>
          ) : (
            <>
              {(unknown || s.copyState !== 'saved') && (
                <button onClick={check}>
                  {s.copyState === 'failed' ? '仅修复副本' : '核对发送记录'}
                </button>
              )}
              {unknown && s.reviewed && <button onClick={end}>停止追查</button>}
            </>
          )}
          {!s.superseded && (
            <button onClick={copy}>{unknown ? '可能重复 · 另建草稿' : '另建草稿'}</button>
          )}
        </>
      )}
    </article>
  )
}
