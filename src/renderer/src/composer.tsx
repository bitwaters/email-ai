import type { Guard } from './assist'
import type { Check } from '../../shared/writing'
import { agreedReminder, reminderDate, suggestedFollowup } from '../../shared/reminder'
import { Receipt } from './receipt'
import type { Editor } from '@tiptap/core'
import { ImagePlus } from 'lucide-react'
import { images } from '../../shared/writing'
import { Rich } from './rich'
import { useDraft } from './draft'
import { useEffect, useRef, useState } from 'react'
import { MailPlus, X, ChevronDown, Paperclip, ShieldCheck } from 'lucide-react'
import { draftView, type DraftView, type ComposeRequest } from '../../shared/writing'
import type { AccountView } from '../../../docs/v1.4/contracts/mail-api'
import './composer.css'

const api = window.mailApi.composer
const titles = { new: '新建邮件', reply: '回复', replyAll: '全部回复', forward: '转发' }
const roles = { to: '收件人', cc: '抄送', bcc: '密送' }
type Role = keyof typeof roles
export function Composer({
  initial,
  accounts,
  close
}: {
  initial: DraftView
  accounts: AccountView[]
  close: (queued?: boolean) => void
}) {
  const { d, change, flush, current, failed, status, state, replace, pending } = useDraft(initial)
  const guard = useRef<Guard>(undefined)
  const instance = useRef<Editor>(undefined)
  const pick = useRef<HTMLInputElement>(null),
    picture = useRef<HTMLInputElement>(null)
  const [busy, working] = useState(false)
  const [configuring, setConfiguring] = useState(false)
  const [remote, syncState] = useState({ state: 'local', automatic: false, other: '' })
  async function sync(action: 'status' | 'sync' | 'keepBoth' | 'auto' | 'manual') {
    if ((action === 'sync' || action === 'keepBoth') && !(await flush(true))) return
    const { accountId, id, revision } = current.current
    const config = action === 'auto' || action === 'manual'
    if (config) setConfiguring(true)
    const r = await api.remote({ draft: { accountId, id, revision }, action })
    if (config) setConfiguring(false)
    if (id !== current.current.id || revision !== current.current.revision) return
    if (r.ok) syncState(r.value)
    else warn('模拟云草稿同步未完成，本机草稿仍可用')
  }
  useEffect(() => {
    void sync('status')
    const check = () => window.setTimeout(() => void sync('status'), 500)
    window.addEventListener('online', check)
    return () => window.removeEventListener('online', check)
  }, [d.id, d.revision])
  const [more, expand] = useState(!!(d.envelope.cc.length || d.envelope.bcc.length))
  const [quote, show] = useState(false)
  const [error, warn] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const e = d.envelope
  const original = d.original
  const different =
    original?.replyTo &&
    original.from.toLowerCase() !== original.replyTo.toLowerCase() &&
    d.mode !== 'forward'
  function update(patch: Partial<typeof e>) {
    change({ ...current.current, envelope: { ...current.current.envelope, ...patch } })
  }
  function edit(patch: Partial<typeof d.editor>) {
    const old = current.current
    const ids = images(patch.doc ?? old.editor.doc)
    const parts = old.parts.filter((p) => !p.inline || ids.has(p.id))
    change({
      ...old,
      parts,
      attachments: parts.map((p) => ({ accountId: old.accountId, id: p.id })),
      editor: { ...old.editor, ...patch }
    })
  }
  function upload(files: File[], inline: boolean, replaceId?: string) {
    if (!files.length || pending.current) return
    const job = async () => {
      working(true)
      warn('')
      try {
        if (!(await flush(true))) return false
        for (const file of files) {
          if (file.size > 50 * 1024 * 1024) throw Error('附件超过 50 MiB')
          const { accountId, id, revision } = current.current
          const ticket = crypto.randomUUID()
          const image = inline && ['image/png', 'image/jpeg'].includes(file.type)
          if (inline && !image && file.type.startsWith('image/')) throw Error('正文图片仅支持 PNG、JPEG')
          const editor = instance.current!
          const pic = editor.schema.nodes.image!
          const doc = image
            ? editor.state.tr
                .replaceSelectionWith(
                  pic.create({ src: 'cid:' + ticket + '@relay.local', alt: file.name, width: 480 })
                )
                .doc.toJSON()
            : undefined
          const result = await api.attach({
            draft: { accountId, id, revision },
            ticket,
            inline: image,
            name: file.name,
            mime: file.type || 'application/octet-stream',
            bytes: new Uint8Array(await file.arrayBuffer()),
            doc,
            replaceId
          })
          if (!result.ok)
            throw Error(
              result.error.code === 'UNSUPPORTED'
                ? '文件类型或内容不安全，未添加'
                : '附件未保存，请检查文件、空间和草稿版本'
            )
          const next = draftView.parse(result.value)
          replace(next)
          if (image) editor.commands.setContent(next.editor.doc, { emitUpdate: false })
        }
        return true
      } catch (e) {
        warn(e instanceof Error ? e.message : '文件未保存')
        return false
      } finally {
        working(false)
      }
    }
    pending.current = job().finally(() => {
      pending.current = undefined
    })
  }
  function selectFile(input: HTMLInputElement, inline: boolean) {
    upload(Array.from(input.files ?? []), inline)
    input.value = ''
  }
  function removePart(id: string) {
    const old = current.current
    change({
      ...old,
      parts: old.parts.filter((p) => p.id !== id),
      attachments: old.attachments.filter((p) => p.id !== id)
    })
  }

  const [ask, remind] = useState(false)
  const [undo, delay] = useState<0 | 5 | 10 | 20 | 30>(5)
  const [followup, follow] = useState('')
  const [reminder, preset] = useState('off')
  const adjusted = useRef(false)
  const intent = useRef('')
  async function queue() {
    if (guard.current?.active) return warn('请先采用或取消当前建议')
    if (!check || busy || check.risks.some((r) => r.blocking)) return
    working(true)
    warn('')
    try {
      const { accountId, id, revision } = d
      const followupAt = followup ? new Date(followup).getTime() : undefined
      if (followupAt !== undefined && !(followupAt > Date.now())) return warn('请选择未来的跟进时间')
      const choice = {
        draft: { accountId, id, revision },
        checkId: check.checkId,
        intentId: intent.current,
        onReconnect: ask ? ('ask' as const) : ('send' as const),
        undoSeconds: undo,
        followupAt
      }
      const r = await window.mailApi.confirm({ purpose: 'send', ...choice })
      if (!r.ok) return warn('未确认发送，请返回编辑后重新核对')
      const result = await api.queue({ ...choice, ...r.value })
      if (result.ok) close(true)
      else warn('未确认入队，请查看发件箱，并检查草稿版本、附件及剩余空间')
    } finally {
      working(false)
    }
  }
  const [check, checked] = useState<Check>()
  const [preview, display] = useState<{ html: string; text: string }>()
  async function review() {
    if (guard.current?.active) return warn('正在生成或有待选建议，请先采用或取消')
    if (pending.current || busy) return
    working(true)
    warn('')
    try {
      if (!(await flush(true))) return
      const { accountId, id, revision } = current.current
      const r = await api.preview({ accountId, id, revision })
      if (r.ok) {
        const result = await api.check({
          draft: { accountId, id, revision },
          strict: guard.current?.strict ?? false
        })
        if (!result.ok) return warn('无法核实身份、权限或附件，请检查账号和草稿')
        intent.current = crypto.randomUUID()
        if (!adjusted.current) {
          const options = await window.mailApi.ai.options({ accountId })
          const on =
            options.ok &&
            options.value.enabled &&
            options.value.writing &&
            suggestedFollowup(r.value.text)
          const agreed = on && agreedReminder(r.value.text)
          preset(agreed ? 'custom' : on ? '3' : 'off')
          follow(agreed || (on ? reminderDate(3) : ''))
        }
        checked(result.value)
        display(r.value)
      } else warn('预览失败，请检查附件和正文格式')
    } finally {
      working(false)
    }
  }
  useEffect(() => {
    if (error.startsWith('正在生成或有待选') && !guard.current?.active) warn('')
  })
  async function dismiss() {
    if (!pending.current && (await flush())) close()
  }
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const field = (role: Role) => (
    <label className="compose-line">
      <span>{roles[role]}</span>
      <input
        aria-label={roles[role]}
        placeholder={role === 'to' ? '输入邮箱地址，多个地址以逗号分隔' : ''}
        autoComplete="off"
        value={e[role].map((v) => v.address).join(',')}
        onChange={(ev) =>
          update({ [role]: ev.target.value.split(/[,，；;]/).map((address) => ({ address })) })
        }
      />
      {role === 'to' && (
        <button onClick={() => expand(!more)} aria-expanded={more}>
          抄送 / 密送
          <ChevronDown />
        </button>
      )}
    </label>
  )
  return (
    <dialog
      className="composer"
      aria-label="邮件编辑器"
      ref={dialog}
      onCancel={(ev) => {
        ev.preventDefault()
        if (preview) display(undefined)
        else if (guard.current?.active) {
          guard.current.cancel()
          warn('')
        } else void dismiss()
      }}
    >
      {preview && (
        <Receipt d={d} view={preview} back={() => display(undefined)}>
          {check && check.risks.length > 0 && (
            <div className="warnings">
              {check.risks.map((r) => (
                <div key={r.reason}>
                  {r.blocking ? '需修改' : '请核实'} · {r.reason}
                </div>
              ))}
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          <footer>
            <label>
              <input type="checkbox" checked={ask} onChange={(ev) => remind(ev.target.checked)} />{' '}
              联网时再确认
            </label>
            <label>
              撤销期{' '}
              <select
                aria-label="撤销期"
                value={undo}
                onChange={(ev) => delay(Number(ev.target.value) as typeof undo)}
              >
                {[0, 5, 10, 20, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} 秒
                  </option>
                ))}
              </select>
            </label>
            <label>
              跟进{' '}
              <select
                aria-label="跟进提醒"
                value={reminder}
                onChange={(ev) => {
                  const value = ev.target.value
                  adjusted.current = true
                  preset(value)
                  follow(
                    value === 'off'
                      ? ''
                      : value === 'custom'
                        ? followup || reminderDate(1)
                        : reminderDate(+value)
                  )
                }}
              >
                <option value="off">不提醒</option>
                <option value="1">明天</option>
                <option value="3">3 天后</option>
                <option value="5">5 天后</option>
                <option value="7">7 天后</option>
                <option value="0">下一个工作日</option>
                <option value="custom">自定义</option>
              </select>
              {reminder === 'custom' && (
                <input
                  type="datetime-local"
                  aria-label="自定义跟进时间"
                  value={followup}
                  onChange={(ev) => follow(ev.target.value)}
                />
              )}
            </label>
            <button
              disabled={busy || !check || check.risks.some((r) => r.blocking)}
              className="send"
              onClick={queue}
            >
              模拟发送
            </button>
          </footer>
        </Receipt>
      )}
      <div
        className="compose-frame"
        style={preview ? { display: 'none' } : undefined}
        inert={busy || !!preview}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDrop={(e) => {
          if (e.defaultPrevented || !e.dataTransfer.files.length) return
          e.preventDefault()
          upload(Array.from(e.dataTransfer.files), false)
        }}
        onKeyDown={(ev) => {
          ev.stopPropagation()
          if (
            !ev.defaultPrevented &&
            ev.key === 'Enter' &&
            (ev.ctrlKey || ev.metaKey) &&
            !ev.nativeEvent.isComposing &&
            ev.keyCode !== 229 &&
            guard.current?.active
          ) {
            ev.preventDefault()
            void review()
          }
        }}
      >
        <header>
          <MailPlus />
          <h2>{titles[d.mode]}</h2>
          {original && (
            <button aria-expanded={quote} onClick={() => show(!quote)}>
              查看原邮件
              <ChevronDown />
            </button>
          )}
          <span className="write-status">{status}</span>
          <button aria-label="关闭编辑器" onClick={dismiss}>
            <X />
          </button>
        </header>
        <div className="compose-fields">
          <div className="compose-line">
            <span>发件人</span>
            <select
              aria-label="发件身份"
              value={e.identityId}
              onChange={async (ev) => {
                const address = ev.target.value
                if (d.identities.includes(address)) {
                  update({ identityId: address })
                  return
                }
                const a = accounts.find((a) => a.address.toLowerCase() === address)
                if (!a || d.source || d.attachments.length || !(await flush())) return
                const result = await api.create({ mode: 'new', accountId: a.accountId })
                if (!result.ok) return warn(result.error.reason)
                const fresh = draftView.parse(result.value)
                const latest = current.current
                change({
                  ...fresh,
                  envelope: { ...latest.envelope, identityId: address },
                  editor: { ...latest.editor, signature: fresh.editor.signature }
                })
              }}
            >
              {d.identities.map((address) => (
                <option key={address} value={address}>
                  {accounts.find((a) => a.accountId === d.accountId)?.label} &lt;{address}&gt;
                </option>
              ))}
              {!d.source &&
                !d.attachments.length &&
                accounts
                  .filter(
                    (a) => a.state === 'connected' && !d.identities.includes(a.address.toLowerCase())
                  )
                  .map((a) => (
                    <option key={a.accountId} value={a.address.toLowerCase()}>
                      {a.label} &lt;{a.address}&gt;
                    </option>
                  ))}
            </select>
          </div>
          {original && (
            <div className="source-note">
              原发件人 {original.from} {original.replyTo && ' · Reply-To ' + original.replyTo}
              {quote && (
                <div className="source-content">
                  <strong>{original.subject}</strong>
                  <div>
                    原收件人 {original.to.join(', ')}{' '}
                    {original.cc.length ? ' · 抄送 ' + original.cc.join(', ') : ''}
                  </div>
                  {original.text}
                </div>
              )}
              {different && (
                <div className="warning">
                  回复地址不同，请先核实。
                  {[original.from, original.replyTo!].map((a) => (
                    <button
                      key={a}
                      onClick={() =>
                        update({
                          to: [
                            { address: a },
                            ...e.to.filter(
                              (v) => v.address !== original.from && v.address !== original.replyTo
                            )
                          ]
                        })
                      }
                    >
                      回复到 {a}
                    </button>
                  ))}
                </div>
              )}
              {!!original.missing.length && (
                <div className="warning">原附件尚未下载，未加入转发 · {original.missing.join('、')}</div>
              )}
            </div>
          )}
          {field('to')}
          {more && (
            <>
              {field('cc')}
              {field('bcc')}
            </>
          )}
          <label className="compose-line">
            <span>主题</span>
            <input
              aria-label="主题"
              maxLength={998}
              value={e.subject}
              onChange={(ev) => update({ subject: ev.target.value })}
            />
          </label>
        </div>
        <Rich
          key={d.id}
          support={{
            flush,
            guard,
            privateEdit: (patch) =>
              change({ ...current.current, privateState: { ...current.current.privateState, ...patch } })
          }}
          draft={current}
          instance={instance}
          upload={upload}
          value={d.editor}
          onEdit={edit}
          onCheck={review}
        />
        <div className="ending">
          <details>
            <summary>签名</summary>
            <textarea
              aria-label="签名"
              maxLength={4096}
              value={d.editor.signature}
              onChange={(ev) => edit({ signature: ev.target.value })}
            />
          </details>
          {original && (
            <label className="quote-choice">
              <input
                type="checkbox"
                checked={d.editor.includeQuote}
                onChange={(ev) => edit({ includeQuote: ev.target.checked })}
              />
              附上原文
            </label>
          )}
        </div>
        <div className="compose-files">
          {d.parts
            .filter((p) => !p.inline)
            .map((p) => (
              <div key={p.id}>
                <Paperclip />
                {p.name} · {Math.ceil(p.bytes / 1024)} KB
                <button aria-label={'移除 ' + p.name} onClick={() => removePart(p.id)}>
                  <X />
                </button>
              </div>
            ))}
        </div>
        {remote.state === 'conflict' && (
          <div className="remote-conflict">
            <strong>模拟云端有不同版本，本机内容未覆盖</strong>
            <p>{remote.other}</p>
            <button onClick={() => sync('keepBoth')}>保留两版</button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {failed && <p role="alert">{state}</p>}
        <footer>
          <input
            type="file"
            hidden
            multiple
            ref={pick}
            aria-label="选择附件"
            onChange={(ev) => selectFile(ev.target, false)}
          />
          <input
            type="file"
            hidden
            ref={picture}
            accept="image/png,image/jpeg"
            aria-label="选择正文图片"
            onChange={(ev) => selectFile(ev.target, true)}
          />
          <button onClick={() => pick.current?.click()}>
            <Paperclip />
            附件
          </button>
          <button onClick={() => picture.current?.click()}>
            <ImagePlus />
            插入图片
          </button>
          <details className="remote-draft">
            <summary>
              <ChevronDown />
              {{
                local: '仅本机',
                synced: '已同步模拟云',
                queued: '待联网同步',
                conflict: '版本冲突',
                failed: '同步失败'
              }[remote.state] ?? '本机草稿'}
            </summary>
            <div>
              <label>
                <input
                  type="checkbox"
                  disabled={configuring}
                  checked={remote.automatic}
                  onChange={(e) => sync(e.target.checked ? 'auto' : 'manual')}
                />{' '}
                此邮箱自动同步后续修改
              </label>
              <button onClick={() => sync('sync')}>同步到模拟云</button>
            </div>
          </details>
          <span className="local-only">{busy ? '正在保存文件…' : '本地模拟'}</span>
          <button onClick={() => flush(true)}>{failed ? '重试保存' : '保存草稿'}</button>
          <button className="send" onClick={review}>
            收件人视图
          </button>
        </footer>
      </div>
    </dialog>
  )
}
export async function startDraft(input: ComposeRequest) {
  const result = await api.create(input)
  return result.ok ? draftView.parse(result.value) : undefined
}
