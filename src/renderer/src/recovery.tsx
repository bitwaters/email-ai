import { useState, useEffect } from 'react'
import type { MailApi } from '../../../docs/v1.4/contracts/mail-api'
import { LockKeyhole } from 'lucide-react'
const api = window.mailApi.storage
export function Restore({ localId, fullOnly = false }: { localId?: string; fullOnly?: boolean }) {
  const [scope, choose] = useState<'full' | 'attachments' | 'memory'>('full')
  const [busy, set] = useState(false)
  const [error, show] = useState('')
  return (
    <div className="restore-row">
      {!fullOnly && (
        <select
          aria-label="恢复范围"
          value={scope}
          onChange={(e) => choose(e.target.value as typeof scope)}
          disabled={busy}
        >
          <option value="full">全部资料</option>
          <option value="attachments">仅修复附件</option>
          <option value="memory">仅合并记忆</option>
        </select>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          set(true)
          try {
            const r = await api.recover({ scope, ...(localId ? { localId } : {}) })
            if (!r.ok)
              show(
                r.error.code === 'STORAGE'
                  ? '请核对密钥、版本和文件完整性。原目录已保留。'
                  : r.error.code === 'UNAVAILABLE'
                    ? '请先关闭编辑器并等待其他操作完成'
                    : r.error.reason
              )
          } finally {
            set(false)
          }
        }}
      >
        {busy ? '正在核验…' : localId ? '恢复此份' : '从备份恢复'}
      </button>
      {error && <p role="status">{error}</p>}
    </div>
  )
}
export function Drive() {
  type Request = Parameters<MailApi['storage']['drive']>[0]
  type Output = Awaited<ReturnType<MailApi['storage']['drive']>>
  const [data, display] = useState<Extract<Output, { ok: true }>['value']>()
  const [hours, interval] = useState<1 | 6 | 24 | 168>(24)
  const [message, say] = useState('')
  const [busy, set] = useState(false)
  const [mode, select] = useState('standard')
  async function run(r: Request) {
    set(true)
    try {
      const response = await api.drive(r)
      if (response.ok) {
        if (r.action !== 'migration') display(response.value)
        if (r.action !== 'list')
          say(
            r.action === 'migration'
              ? '迁移目录已校验，请将恢复密钥分开保存。'
              : '操作完成，已核验恢复点。'
          )
      } else
        say(
          response.error.code === 'CANCELLED' ? '已取消' : '请检查备份盘、空间、锁及密钥位置，再重试。'
        )
    } finally {
      set(false)
    }
  }
  useEffect(() => {
    void api.lock('status').then((r) => {
      if (r.ok) select(r.value.mode)
    })
  }, [])
  return (
    <>
      <details
        className="recovery"
        onToggle={(e) => {
          if (e.currentTarget.open && !busy) void run({ action: 'list' })
        }}
      >
        <summary>外部备份与换机</summary>
        <p>
          先选择备份位置，再把恢复密钥单独保存在另一目录。原机和密钥都丢失后将无法恢复。迁移目录不含有效授权和索引。
        </p>
        <fieldset disabled={busy}>
          <select
            value={hours}
            aria-label="备份频率"
            onChange={(e) => interval(Number(e.target.value) as typeof hours)}
          >
            <option value={1}>每小时</option>
            <option value={6}>每 6 小时</option>
            <option value={24}>每天</option>
            <option value={168}>每周</option>
          </select>
          <button onClick={() => run({ action: 'configure', hours })}>设置备份目录</button>
          <button onClick={() => run({ action: 'migration', hours: 24 })}>导出迁移包</button>
          {data && data.hours > 0 && (
            <>
              <p>每 {data.hours} 小时 · 保留 7 个日、4 个周、12 个月恢复点</p>
              <button onClick={() => run({ action: 'take' })}>备份到已选目录</button>
              {data.points.map((p) => (
                <div key={p.id}>
                  {new Date(p.at).toLocaleString()} · {p.files} 个文件 · 未下载 {p.missing} · 省略缓存{' '}
                  {p.omitted}
                  <button onClick={() => run({ action: 'pin', id: p.id, value: !p.protected })}>
                    {p.protected ? '解除保护' : '长期保留'}
                  </button>
                </div>
              ))}
            </>
          )}
        </fieldset>
        <p role="status">{busy ? '正在检查备份目录…' : message}</p>
        <Restore />
      </details>
      <details className="recovery">
        <summary>应用锁</summary>
        <p>
          标准模式随系统解锁。隐私模式锁定界面，允许后台收信。高安全模式锁定时关闭资料库并释放密钥。通知不显示正文。
        </p>
        <select
          aria-label="锁定方式"
          value={mode}
          onChange={async (e) => {
            const r = await api.lock(e.target.value as 'standard' | 'privacy' | 'high')
            if (r.ok) select(r.value.mode)
          }}
        >
          <option value="standard">标准模式</option>
          <option value="privacy">隐私模式</option>
          <option value="high">高安全模式</option>
        </select>
        {mode !== 'standard' && (
          <button onClick={() => void api.lock('lock')}>
            <LockKeyhole size={14} /> 立即锁定
          </button>
        )}
      </details>
    </>
  )
}
