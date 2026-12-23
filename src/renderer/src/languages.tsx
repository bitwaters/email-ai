import { useEffect, useState } from 'react'
import type { Options, TermView, TermRequest } from '../../shared/language'
import type { Detail } from '../../../docs/v1.4/contracts/mail-api'
import { languageOf } from '../../shared/parallel'
import './languages.css'

export const names = { 'zh-CN': '中文', en: 'English', fr: 'Français', ar: 'العربية' }
export const langs = Object.entries(names).map(([id, v]) => (
  <option key={id} value={id}>
    {v}
  </option>
))
export const models = (
  <>
    <option value="device">模拟甲</option>
    <option value="device-b">模拟乙</option>
  </>
)
const api = window.mailApi.ai
export function useOptions(accountId: string) {
  const [settings, set] = useState<Options & { revision: number }>()
  const [version, reload] = useState(0)
  useEffect(() => {
    let active = true
    set(undefined)
    void api.options({ accountId }).then((r) => {
      if (active && r.ok) set(r.value)
    })
    const listener = () => reload((i) => i + 1)
    window.addEventListener('relay:terms', listener)
    window.addEventListener('relay:language', listener)
    return () => {
      active = false
      window.removeEventListener('relay:language', listener)
      window.removeEventListener('relay:terms', listener)
    }
  }, [accountId, version])
  return settings
}
export function LanguageSettings({ accountId }: { accountId: string }) {
  const s = useOptions(accountId)
  const [info, notify] = useState('')
  const [busy, hold] = useState(false)
  if (!s) return null
  async function save(patch: Partial<Options>) {
    if (!s || busy) return
    hold(true)
    const r = await api.configure({ accountId, settings: { ...s, ...patch } })
    notify(r.ok ? '此邮箱的语言设置已保存' : '设置发生变化，请重新打开')
    hold(false)
    window.dispatchEvent(new Event('relay:language'))
  }
  const toggle = (
    key: 'enabled' | 'translation' | 'writing' | 'analysis' | 'autoTranslate' | 'strict',
    label: string
  ) => (
    <label>
      <input type="checkbox" checked={s[key]} onChange={(e) => void save({ [key]: e.target.checked })} />
      {label}
    </label>
  )
  return (
    <fieldset disabled={busy} className="language-settings">
      <div className="ai-line">
        {toggle('enabled', '启用本机模拟模型')}
        <select
          aria-label="默认模拟模型"
          value={s.model}
          onChange={(e) => void save({ model: e.target.value as Options['model'] })}
        >
          {models}
        </select>
      </div>
      {s.enabled && (
        <>
          <div className="ai-line">
            <label>
              母语
              <select
                value={s.native}
                onChange={(e) => void save({ native: e.target.value as Options['native'] })}
              >
                {langs}
              </select>
            </label>
            <label>
              写信目标语言
              <select
                value={s.target}
                onChange={(e) => void save({ target: e.target.value as Options['target'] })}
              >
                {langs}
              </select>
            </label>
          </div>
          <div className="ai-line">
            {toggle('translation', '翻译')}
            {toggle('writing', 'AI 写作')}
            {toggle('analysis', '日常分析')}
            {toggle('strict', '严格校对')}
          </div>
          {s.translation && toggle('autoTranslate', '打开获准的外语邮件时自动翻译')}
          <p>模拟模型仅演示样例短语，未覆盖的内容会保留原文。</p>
        </>
      )}
      <Terms accountId={accountId} />
      {info && <small role="status">{info}</small>}
    </fieldset>
  )
}
const scopes = { global: '个人通用', account: '此邮箱', contact: '联系人', project: '项目' }
function Terms({ accountId }: { accountId: string }) {
  const [v, set] = useState<TermView>()
  const [error, report] = useState('')
  const [raw, type] = useState('')
  async function run(r: TermRequest) {
    const result = await api.terms(r)
    if (!result.ok) {
      report('请核对术语格式或重新预览')
      return
    }
    set(result.value)
    report('')
    if (r.action === 'apply' || r.action === 'remove') {
      type('')
      window.dispatchEvent(new Event('relay:terms'))
    }
  }
  useEffect(() => {
    void run({ accountId, action: 'list' })
  }, [accountId])
  return (
    <details className="editor-terms">
      <summary>术语与固定译法 · {v?.items.length ?? 0}</summary>
      {v?.items.map((t) => (
        <div key={t.id} className="ai-line">
          <span>
            {t.word} → {t.keep ? t.word : t.value} · {t.target} · {scopes[t.scope]} {t.name}
          </span>
          <button onClick={() => run({ accountId, action: 'remove', id: t.id })}>移除</button>
        </div>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          void run({
            accountId,
            action: 'preview',
            raw: JSON.stringify({ ...Object.fromEntries(f), keep: f.has('keep') })
          })
        }}
      >
        <input required placeholder="原词" name="word" aria-label="原词" />
        <input required name="value" placeholder="指定译法" aria-label="指定译法" />
        <select name="from" aria-label="原语言">
          <option value="auto">自动识别</option>
          {langs}
        </select>
        <select name="target" aria-label="术语目标语言">
          {langs}
        </select>
        <select name="scope" defaultValue="account" aria-label="生效范围">
          {Object.entries(scopes).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <input name="name" aria-label="范围名称" placeholder="联系人邮箱或项目名" />
        <input name="note" placeholder="说明" aria-label="术语说明" />
        <label>
          <input type="checkbox" name="keep" />
          保留原样
        </label>
        <button className="ai-secondary">预览新增</button>
      </form>
      <details>
        <summary>导入术语规则</summary>
        <textarea
          aria-label="术语 JSON"
          value={raw}
          placeholder='[{"word":"RFI","value":"技术澄清单","target":"zh-CN"}]'
          onChange={(e) => {
            type(e.target.value)
            set((prev) => prev && { ...prev, planId: undefined })
          }}
        />
        <button onClick={() => run({ accountId, action: 'preview', raw })}>预览导入</button>
      </details>
      {v?.planId && (
        <div>
          <p>
            新增 {v.preview.length} 条 · 已排除或忽略 {v.skipped} 项
          </p>
          {v.preview.map((t, i) => (
            <p key={i}>
              {t.word} → {t.keep ? t.word : t.value} · {t.from} → {t.target} · {scopes[t.scope]} {t.name}{' '}
              {t.note}
            </p>
          ))}
          {!!v.preview.length && (
            <button
              className="ai-primary"
              onClick={() => run({ accountId, action: 'apply', planId: v.planId! })}
            >
              确认写入术语
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
type View = 'body' | 'both' | 'side' | 'translation'
export function useReading(message: Detail) {
  const { accountId, id, revision, renderTicket } = message
  const s = useOptions(accountId)
  const [view, show] = useState<View>('body')
  const [info, note] = useState('')
  const [available, mark] = useState(false)
  const [busy, wait] = useState(false)
  const [generation, next] = useState(0)
  const [target, choose] = useState<Options['native']>()
  const [manual, request] = useState('')
  const [choice, pick] = useState<string>()
  const [conflicts, offer] = useState<TermView['items']>([])
  const permitted = s?.enabled && s.translation && !!message.blocks.length
  useEffect(() => {
    let active = true
    show('body')
    mark(false)
    offer([])
    note('')
    wait(false)
    if (!permitted || (!manual && !s.autoTranslate)) return
    wait(true)
    void api
      .read({
        accountId,
        id,
        revision,
        renderTicket,
        manual: !!manual,
        target: target ?? s.native,
        choice,
        intent: manual || undefined
      })
      .then((r) => {
        if (!active) return
        wait(false)
        if (!r.ok) {
          if (r.error.code === 'CONFLICT') {
            note('译法有冲突，请指定本次译法或在设置中修正术语')
            void api.terms({ accountId, action: 'list' }).then((result) => {
              if (active && result.ok)
                offer(
                  result.value.items.filter(
                    (t) =>
                      t.target === (target ?? s.native) &&
                      message.blocks.some((b) => b.blockId === 'body' && b.text.includes(t.word))
                  )
                )
            })
          } else if (manual) note('无法翻译，已保留原文')
          return
        }
        const has = r.value.some((v) => v.original !== v.translated)
        if (has) {
          next((n) => n + 1)
          mark(true)
          show('both')
        } else if (manual) note('模拟词库未覆盖或与目标语言相同')
      })
    return () => {
      active = false
    }
  }, [permitted, s?.revision, renderTicket, manual, target, choice])
  const foreign = message.blocks.some(
    (b) =>
      b.blockId === 'body' &&
      b.text.split('\n').some((t) => {
        const lang = languageOf(t)
        return lang !== 'und' && lang !== s?.native
      })
  )
  const bar =
    permitted && (foreign || manual || available) ? (
      <div className="read-languages">
        {available &&
          (
            [
              ['body', '原文'],
              ['both', '双语'],
              ['translation', '译文'],
              ['side', '左右对照']
            ] as const
          ).map(([k, title]) => (
            <button key={k} aria-pressed={view === k} onClick={() => show(k)}>
              {title}
            </button>
          ))}
        <select
          aria-label="阅读目标语言"
          value={target ?? s.native}
          onChange={(e) => {
            choose(e.target.value as Options['native'])
            request(crypto.randomUUID())
          }}
        >
          {langs}
        </select>
        <button disabled={busy} onClick={() => request(crypto.randomUUID())}>
          {busy ? '正在翻译…' : available ? '重新翻译' : '翻译'}
        </button>
        {conflicts.length > 0 && (
          <select
            aria-label="本次阅读指定译法"
            value={choice ?? ''}
            onChange={(e) => {
              pick(e.target.value)
              request(crypto.randomUUID())
            }}
          >
            <option value="" disabled>
              选择译法
            </option>
            {conflicts.map((t) => (
              <option key={t.id} value={t.id}>
                {t.word} → {t.keep ? t.word : t.value} {t.name}
              </option>
            ))}
          </select>
        )}
        <small>{info || '本机模拟'}</small>
      </div>
    ) : null
  return { bar, path: permitted && available && view !== 'body' ? view + '?v=' + generation : 'body' }
}
