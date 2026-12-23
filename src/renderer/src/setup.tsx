import { Restore } from './recovery'
import type { Plan } from '../../shared/removal'
import { Workspace } from './workspace'
import { useEffect, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleCheck,
  CircleAlert,
  Mail,
  AtSign,
  SlidersHorizontal,
  ShieldCheck,
  CloudOff,
  Inbox,
  Send,
  LoaderCircle,
  LockKeyhole
} from 'lucide-react'
import type { AccountView, ProviderInput } from '../../../docs/v1.4/contracts/mail-api'
import type { Provider } from '../../shared/accounts'

const api = window.mailApi
type Service = { key: string; label: string; verification: string }
type Draft = Omit<Provider, 'credentialHandle'>
type Endpoint = Draft['settings']['imap']
type CheckResult = { receive: string; send: string; warnings: string[] }

function defaults(preset: Provider['preset']): Draft {
  const address = 'lin.' + preset + '@example.test'
  return {
    preset,
    provider: 'imap_smtp',
    address,
    settings: {
      version: 1,
      profile: { version: 1, label: '林一', aliases: [], signature: '' },
      imap: { host: 'imap.example.test', port: 993, security: 'tls', login: address },
      smtp: { host: 'smtp.example.test', port: 465, security: 'tls', login: address },
      storage: 'standard',
      retention: 'sync',
      proxy: 'direct'
    }
  }
}

function Server({
  protocol,
  value,
  update
}: {
  protocol: 'imap' | 'smtp'
  value: Endpoint
  update: (patch: Partial<Endpoint>) => void
}) {
  const imap = protocol === 'imap'
  return (
    <fieldset className="server">
      <legend>{imap ? '收信 · IMAP' : '发信 · SMTP'}</legend>
      <label>
        服务器
        <input required value={value.host} onChange={(e) => update({ host: e.target.value })} />
      </label>
      <label>
        端口
        <input
          min={1}
          max={65535}
          type="number"
          required
          value={value.port || ''}
          onChange={(e) => update({ port: +e.target.value })}
        />
      </label>
      <label>
        加密方式
        <select
          value={value.security}
          onChange={(e) =>
            update({
              security: e.target.value as Endpoint['security'],
              port: e.target.value === 'tls' ? (imap ? 993 : 465) : imap ? 143 : 587
            })
          }
        >
          <option value="tls">TLS</option>
          <option value="starttls">STARTTLS</option>
        </select>
      </label>
      <label className="wide">
        登录名
        <input
          type="email"
          required
          value={value.login}
          onChange={(e) => update({ login: e.target.value })}
        />
      </label>
    </fieldset>
  )
}

function Connect({
  services,
  initial,
  cancel,
  done
}: {
  services: Service[]
  initial: Draft['preset']
  cancel?: () => void
  done: (a: AccountView) => void
}) {
  const [draft, setDraft] = useState(() => defaults(initial))
  const [tested, setTested] = useState<ProviderInput>()
  const [check, setCheck] = useState<CheckResult>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [ai, setAi] = useState(false)
  const { settings: s, address, preset } = draft
  const { profile } = s
  function edit(next: Draft) {
    setDraft(next)
    setTested(undefined)
    setCheck(undefined)
    setError('')
  }
  const configure = (patch: Partial<typeof s>) => edit({ ...draft, settings: { ...s, ...patch } })
  function updateAddress(next: string) {
    const follow = (ep: Endpoint) => (ep.login === address ? { ...ep, login: next } : ep)
    edit({ ...draft, address: next, settings: { ...s, imap: follow(s.imap), smtp: follow(s.smtp) } })
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (tested && !ai) {
      setAi(true)
      return
    }
    setBusy(true)
    try {
      if (ai && tested) {
        const saved = await api.accounts.save(tested)
        if (saved.ok) done(saved.value)
        else {
          edit(draft)
          setAi(false)
          setError(saved.error.reason)
        }
        return
      }
      const auth = await api.accounts.authorize({ preset, address })
      if (!auth.ok) {
        setError('请使用以 @example.test 结尾的模拟地址')
        return
      }
      const input = { ...draft, ...auth.value }
      const result = await api.accounts.test(input)
      if (!result.ok) {
        setError(result.error.reason)
        return
      }
      setCheck(result.value)
      if (result.value.receive === '通过' && result.value.send === '通过') setTested(input)
    } catch {
      setError('后台连接已中断，请重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit}>
      <div className="steps">
        <span className={ai ? 'done' : 'current'}>
          <i>{ai ? <Check /> : 1}</i>接入邮箱
        </span>
        <b />
        <span className={ai ? 'current' : ''}>
          <i>2</i>AI 设置
        </span>
      </div>
      <h1>{ai ? '是否启用 AI？' : cancel ? '添加邮箱' : '添加第一个邮箱'}</h1>
      {ai ? (
        <>
          <p className="sub">{address} 的收发连接已通过测试。</p>
          <div className="ai-option">
            <CloudOff />
            <div>
              <strong>暂不启用 AI</strong>
              <p>邮件只保存在本机，不会发送给模型。</p>
            </div>
            <CircleCheck />
          </div>
          <p className="note">当前使用合成邮件。接入后可在「设置 → AI 与翻译」手动开启本机模拟模型。</p>
        </>
      ) : (
        <>
          <p className="sub">选择邮箱服务，使用模拟身份体验接入流程。</p>
          <fieldset disabled={busy} className="setup-fields">
            <div className="services" aria-label="邮箱服务">
              {services.map(({ key, label, verification }, i) => {
                const Icon = [Mail, AtSign, SlidersHorizontal][i]!
                return (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={preset === key}
                    onClick={() => edit(defaults(key as Draft['preset']))}
                  >
                    <Icon />
                    <span>
                      <strong>{label}</strong>
                      <small>{verification}</small>
                    </span>
                    {preset === key && <Check className="tick" />}
                  </button>
                )
              })}
            </div>
            <div className="identity">
              <label>
                发件人姓名
                <input
                  required
                  autoComplete="off"
                  value={profile.label}
                  maxLength={64}
                  onChange={(e) => configure({ profile: { ...profile, label: e.target.value } })}
                />
              </label>
              <label>
                模拟邮箱地址
                <input
                  required
                  type="email"
                  autoComplete="off"
                  value={address}
                  onChange={(e) => updateAddress(e.target.value)}
                />
              </label>
            </div>
            {preset === 'custom' &&
              (['imap', 'smtp'] as const).map((p) => (
                <Server
                  key={p}
                  protocol={p}
                  value={s[p]}
                  update={(patch) => configure({ [p]: { ...s[p], ...patch } })}
                />
              ))}
            <details>
              <summary>
                <ChevronDown />
                更多设置
              </summary>
              <div className="extras">
                <label>
                  代理线路
                  <select
                    value={s.proxy}
                    onChange={(e) => configure({ proxy: e.target.value as typeof s.proxy })}
                  >
                    <option value="direct">直连</option>
                    <option value="system">模拟系统代理</option>
                    <option value="custom">模拟自定义代理</option>
                    <option value="broken">模拟代理故障</option>
                  </select>
                </label>
                <label>
                  别名（用逗号分隔）
                  <input
                    type="email"
                    multiple
                    placeholder="alias@example.test"
                    value={profile.aliases.join(',')}
                    onChange={(e) =>
                      configure({
                        profile: {
                          ...profile,
                          aliases: e.target.value ? e.target.value.split(',').map((a) => a.trim()) : []
                        }
                      })
                    }
                  />
                </label>
                <label>
                  签名
                  <textarea
                    rows={2}
                    maxLength={2000}
                    placeholder="可选"
                    value={profile.signature}
                    onChange={(e) => configure({ profile: { ...profile, signature: e.target.value } })}
                  />
                </label>
                <div className="two">
                  <label>
                    下载范围
                    <select
                      value={s.storage}
                      onChange={(e) => configure({ storage: e.target.value as typeof s.storage })}
                    >
                      <option value="economy">节省空间</option>
                      <option value="standard">标准 · 附件按需</option>
                      <option value="full">完整归档</option>
                    </select>
                  </label>
                  <label>
                    保留策略
                    <select
                      value={s.retention}
                      onChange={(e) => configure({ retention: e.target.value as typeof s.retention })}
                    >
                      <option value="sync">标准同步</option>
                      <option value="personal">个人存档</option>
                    </select>
                  </label>
                </div>
                {s.storage === 'full' && (
                  <p className="note">
                    完整归档会下载所有附件和可用原件，长期保存在本机，需要更多空间。
                  </p>
                )}
                {s.retention === 'personal' && (
                  <p className="note">远端删除后仍保留已下载的资料，尚未下载的文件无法离线使用。</p>
                )}
              </div>
            </details>
          </fieldset>
          <div className="checks" aria-live="polite">
            {(['receive', 'send'] as const).map((key, i) => {
              const Icon = i ? Send : Inbox
              const state = check?.[key]
              return (
                <div key={key}>
                  <Icon />
                  {i ? '发信' : '收信'}连接
                  <span className={!state ? '' : state === '通过' ? 'success' : 'warning'}>
                    {busy ? '测试中…' : state || '待测试'}
                    {state && (state === '通过' ? <CircleCheck /> : <CircleAlert />)}
                  </span>
                </div>
              )
            })}
            {check?.warnings.map((w) => (
              <p key={w} className="note">
                {w}
              </p>
            ))}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <div className="actions">
        {ai ? (
          <button className="quiet" type="button" disabled={busy} onClick={() => setAi(false)}>
            上一步
          </button>
        ) : cancel ? (
          <button className="quiet" type="button" disabled={busy} onClick={cancel}>
            取消
          </button>
        ) : (
          <small>
            <ShieldCheck />
            测试连接不会发送邮件
          </small>
        )}
        <button className="primary" disabled={busy}>
          {busy ? (
            <>
              <LoaderCircle className="animate-spin" />
              {ai ? '正在保存' : '正在测试'}
            </>
          ) : (
            <>
              {ai ? '跳过 AI 并完成' : tested ? '下一步' : '测试收发连接'}
              <ArrowRight />
            </>
          )}
        </button>
      </div>
    </form>
  )
}

function SavedAccount({
  account: a,
  update
}: {
  account: AccountView
  update: (accounts: AccountView[]) => void
}) {
  const [status, setStatus] = useState('')
  const [folders, setFolders] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [impact, setImpact] = useState<Plan>()
  const disconnected = a.state === 'disconnected'
  async function inspect() {
    setBusy(true)
    setStatus('')
    try {
      const result = await api.accounts.inspectRemoval({ accountId: a.accountId })
      if (result.ok) setImpact(result.value)
      else setStatus(result.error.reason)
    } finally {
      setBusy(false)
    }
  }
  async function remove(action: 'disconnect' | 'purgeLocal') {
    if (!impact || busy) return
    const choice = { accountId: a.accountId, planId: impact.planId, action }
    setBusy(true)
    try {
      const approved = await api.confirm({ purpose: 'remove', ...choice })
      if (!approved.ok) {
        setStatus(approved.error.reason)
        return
      }
      const result = await api.accounts.remove({ ...choice, ...approved.value })
      setImpact(undefined)
      if (!result.ok) {
        const { code, reason } = result.error
        setStatus(
          code === 'CONFLICT' || code === 'POLICY'
            ? '预览失效或仍有操作待核对，请检查后重新预览'
            : code === 'UNAVAILABLE'
              ? '有任务进行中，请稍后重试'
              : reason
        )
      } else setStatus(action === 'disconnect' ? '已断开，已下载的资料仍可阅读' : '')
      const list = await api.accounts.list()
      if (list.ok) update(list.value)
      else setStatus(list.error.reason)
    } finally {
      setBusy(false)
    }
  }
  const refresh = async () => {
    setBusy(true)
    try {
      setImpact(undefined)
      const auth = disconnected
        ? await api.accounts.authorize({ address: a.address, preset: a.capabilities[0]! })
        : undefined
      if (auth && !auth.ok) {
        setStatus(auth.error.reason)
        return
      }
      const result = await api.accounts.test({
        address: a.address,
        provider: 'imap_smtp',
        preset: a.capabilities[0]!,
        settings: {
          version: 1,
          refreshAccountId: a.accountId,
          revision: a.revision,
          ...(auth ? { reauthorization: auth.value.credentialHandle } : {})
        }
      })
      setStatus(
        result.ok
          ? ['收信' + result.value.receive, '发信' + result.value.send, ...result.value.warnings].join(
              ' · '
            )
          : result.error.reason
      )
      const list = await api.accounts.list()
      if (list.ok) update(list.value)
      await read()
    } finally {
      setBusy(false)
    }
  }
  const read = async () => {
    const result = await api.accounts.folders({ accountId: a.accountId })
    if (result.ok) setFolders(result.value.filter((f) => f.purpose).map((f) => f.name))
  }
  return (
    <div className="account">
      <div className="saved">
        <Mail />
        <div>
          <strong>{a.label}</strong>
          <p>{a.address}</p>
        </div>
        {a.state === 'connected' ? (
          <small className="success">
            <CircleCheck />
            收发已验证
          </small>
        ) : (
          <small className="warning">{disconnected ? '已断开 · 保留本机资料' : '需要重新验证'}</small>
        )}
      </div>
      <details
        onToggle={(event) => {
          if (event.currentTarget.open) void read()
          else setImpact(undefined)
        }}
      >
        <summary>
          <ChevronDown />
          连接详情
        </summary>
        <p>
          {a.capabilities.includes('oauth2')
            ? '模拟 OAuth'
            : a.capabilities.includes('authorization-code')
              ? '模拟授权码'
              : '待核实'}{' '}
          · {a.capabilities.includes('proxy:direct') ? '直连' : '模拟代理'}
        </p>
        <p>已确认目录　{folders.join('、') || '暂无'}</p>
        <button type="button" disabled={busy} onClick={refresh}>
          {disconnected ? '重新授权并连接' : '重新测试连接'}
        </button>
        <button type="button" disabled={busy} onClick={impact ? () => setImpact(undefined) : inspect}>
          {impact ? '取消管理' : '管理本机资料'}
        </button>
        {impact && (
          <div className="removal" role="group" aria-label="本机资料预览">
            <strong>{a.address}</strong>
            <p>
              本机邮件 {impact.localMessages} 封，其中本地归档 {impact.localArchives} 封。草稿{' '}
              {impact.localDrafts} 份，文件 {impact.localFiles} 个。
            </p>
            <p>
              待同步 {impact.pendingChanges} 项 · 保存的搜索 {impact.affectedSearches} 项
            </p>
            <p>
              待核发件 {impact.unresolvedSends} 项 · 已停止追查 {impact.stoppedSends} 项 · 待核费用{' '}
              {impact.pendingCharges} 项
            </p>
            <p>
              在途调用结束后可清除。已用和待核费用保留匿名合计。清除会移除以上本机资料，无法撤销。请先保留所需资料。远端邮件和其他邮箱不受影响。
            </p>
            {!disconnected && (
              <button type="button" disabled={busy} onClick={() => remove('disconnect')}>
                断开并保留资料
              </button>
            )}
            <button
              type="button"
              className="purge"
              disabled={busy || !!impact.unresolvedSends}
              onClick={() => remove('purgeLocal')}
            >
              清除本机资料…
            </button>
          </div>
        )}
        <p role="status">{status}</p>
      </details>
    </div>
  )
}

export function Setup({ version }: { version: string }) {
  const [accounts, setAccounts] = useState<AccountView[]>([])
  const [services, setServices] = useState<Service[]>([])
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [locked, secure] = useState(false)
  async function load() {
    setError('')
    const lock = await api.storage.lock('status')
    if (lock.ok && lock.value.locked) {
      secure(true)
      return
    }
    setServices([])
    const list = await api.accounts.list()
    if (!list.ok) {
      setError(list.error.reason)
      return
    }
    const items = await api.accounts.presets()
    if (!items.ok) {
      setError(items.error.reason)
      return
    }
    setServices(items.value)
    setAccounts(list.value)
    setAdding(!list.value.length)
  }
  useEffect(() => {
    const unsubscribe = api.subscribe('sync', (e) => {
      if (!e.accountId && e.state === 'disconnected') setError('后台连接已中断')
    })
    void load()
    return unsubscribe
  }, [])
  if (locked)
    return (
      <main className="setup">
        <div className="surface">
          <section className="panel">
            <LockKeyhole />
            <h1>往来已锁定</h1>
            <button
              className="primary"
              onClick={async () => {
                const r = await api.storage.lock('unlock')
                if (!r.ok) setError('请使用对应的应用解锁文件')
              }}
            >
              {'解锁往来'}
            </button>
            <p role="alert">{error}</p>
          </section>
        </div>
      </main>
    )
  if (!error && services.length && accounts.length && !adding)
    return (
      <Workspace
        key={accounts.map((a) => a.accountId).join(':')}
        accounts={accounts}
        version={version}
        add={() => setAdding(true)}
        settings={accounts.map((a) => (
          <SavedAccount key={a.accountId} account={a} update={setAccounts} />
        ))}
      />
    )
  return (
    <main className="setup">
      <div className="surface">
        <header>
          <div className="brand">
            <span>
              <Mail />
            </span>
            往来 <em>Relay</em>
          </div>
          <small>
            <LockKeyhole />
            本地模拟
          </small>
        </header>
        <section className="panel">
          {error ? (
            <div role="alert">
              <h1>{error}</h1>
              <button className="primary" onClick={load}>
                重新连接
              </button>
            </div>
          ) : !services.length ? (
            <p role="status">正在打开本地资料…</p>
          ) : (
            <Connect
              services={services}
              initial={accounts.length ? '163' : 'gmail'}
              cancel={accounts.length ? () => setAdding(false) : undefined}
              done={(a) => {
                setAccounts([...accounts, a])
                setAdding(false)
              }}
            />
          )}
          {(!accounts.length || error) && <Restore fullOnly />}
        </section>
        <footer>
          <span>仅限模拟数据，请勿填写真实邮箱或凭据</span>
          <output>v{version}</output>
        </footer>
      </div>
    </main>
  )
}
