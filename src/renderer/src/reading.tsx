import type { Brief } from '../../shared/language'
import { BriefView } from './brief'
import { useReading } from './languages'
import { useState, useEffect } from 'react'
import { ExternalLink, FileText, Ellipsis, ShieldAlert } from 'lucide-react'
import type { Detail } from '../../../docs/v1.4/contracts/mail-api'
import { sample } from '../../shared/messages'

export function ReadingPane({
  message,
  brief,
  reload,
  ready
}: {
  message: Detail
  brief?: Brief
  reload?: () => void
  ready?: () => void
}) {
  const lang = useReading(message)
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [retired, setRetired] = useState<string>()
  useEffect(
    () =>
      window.mailApi.subscribe('message', (event) => {
        if (event.state === 'retired') setRetired(event.id)
      }),
    []
  )
  if (retired === message.renderTicket) return null
  const { accountId, id, revision } = message
  async function review(action: 'report' | 'falsePositive') {
    const result = await window.mailApi.settings.security({ action, target: { accountId, id } })
    if (result.ok) reload?.()
    else setFeedback(result.error.reason)
  }
  async function file(id: string, action: 'preview' | 'saveAs' | 'download' | 'keep' | 'releaseCache') {
    setBusy(true)
    setPreview('')
    setFeedback('')
    try {
      const result = await window.mailApi.messages.file({ part: { accountId, id }, action })
      if (!result.ok) {
        if (result.error.code !== 'CANCELLED') setFeedback(result.error.reason)
        if (result.error.code === 'UNSUPPORTED') reload?.()
      } else if (action === 'preview') setPreview(result.value.jobId)
      else if (action === 'saveAs') setFeedback('已保存到所选位置')
      else reload?.()
    } finally {
      setBusy(false)
    }
  }
  async function open(linkId: string) {
    const confirmation = await window.mailApi.confirm({
      purpose: 'openLink',
      target: linkId,
      accountId,
      revision
    })
    if (!confirmation.ok) {
      setFeedback(confirmation.error.code === 'CANCELLED' ? '' : confirmation.error.reason)
      return
    }
    const result = await window.mailApi.messages.link({
      message: { accountId, id, revision },
      linkId,
      ...confirmation.value
    })
    setFeedback(result.ok || result.error.code === 'CANCELLED' ? '' : result.error.reason)
  }
  return (
    <article className="body-view">
      <h2>{message.subject}</h2>
      <div className="envelope">
        <span className="avatar">
          {(message.from.label || message.from.address).slice(0, 1).toUpperCase()}
        </span>
        <div className="sender">
          <strong>{message.from.label}</strong> &lt;{message.from.address}&gt;
          <p>收件人　{message.to.map((a) => a.address).join('、')}</p>
          {message.cc.length > 0 && <p>抄送　{message.cc.map((a) => a.address).join('、')}</p>}
        </div>
        <time>
          {new Date(message.time).toLocaleString('zh-CN', {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          })}
        </time>
        {reload && (
          <details className="security-actions">
            <summary aria-label="更多操作">
              <Ellipsis />
            </summary>
            <div>
              <button onClick={() => review('report')}>
                <ShieldAlert />
                标记诈骗并隔离
              </button>
              {message.warnings.length > 0 && (
                <button onClick={() => review('falsePositive')}>标记误报</button>
              )}
            </div>
          </details>
        )}
      </div>
      {message.replyTo && <div className="sender">回复至 {message.replyTo.address}</div>}
      {message.warnings.map((text) => (
        <p className="risk" key={text}>
          {text}
        </p>
      ))}
      {brief?.source.revision === revision && <BriefView value={brief} />}
      {lang.bar}
      <iframe
        key={message.renderTicket}
        title="邮件正文"
        onLoad={ready}
        sandbox=""
        referrerPolicy="no-referrer"
        src={'relay-view://mail/' + message.renderTicket + '/' + lang.path}
      />
      {message.blocks
        .filter((b) => b.blockId.startsWith('link:'))
        .map((b, i) => (
          <button key={b.blockId} onClick={() => open(b.blockId.slice(5))}>
            <ExternalLink size={15} />[{i + 1}] {b.text}
          </button>
        ))}
      {message.files.map((part) => (
        <div className="part" key={part.id}>
          <FileText />
          <div>
            <strong>{part.name}</strong>
            <small>
              {part.state === 'remote'
                ? '尚未下载'
                : part.state === 'quarantine'
                  ? '已隔离 · ' + part.risk
                  : part.state === 'kept'
                    ? '已固定 · ' + part.risk
                    : '已下载 · ' + part.risk}
            </small>
          </div>
          {part.state === 'remote' && (
            <button disabled={busy} onClick={() => file(part.id, 'download')}>
              {busy ? '下载中…' : '下载'}
            </button>
          )}
          {part.state === 'available' && (
            <>
              <button disabled={busy} onClick={() => file(part.id, 'keep')}>
                固定
              </button>
              <button disabled={busy} onClick={() => file(part.id, 'releaseCache')}>
                清缓存
              </button>
            </>
          )}
          {['available', 'kept'].includes(part.state) &&
            !message.warnings.some((w) => w.startsWith('已隔离')) && (
              <button disabled={busy} onClick={() => file(part.id, 'preview')}>
                预览
              </button>
            )}
          {part.state !== 'remote' && (
            <button disabled={busy} onClick={() => file(part.id, 'saveAs')}>
              另存为
            </button>
          )}
        </div>
      ))}
      {preview && (
        <section>
          <button onClick={() => setPreview('')}>关闭预览</button>
          <iframe
            sandbox=""
            title="附件预览"
            src={'relay-view://mail/' + message.renderTicket + '/preview/' + preview}
          />
        </section>
      )}
      {feedback && <p role="alert">{feedback}</p>}
    </article>
  )
}

export function BodyProbe({ version }: { version: string }) {
  const [data, setData] = useState<Detail>()
  const [error, setError] = useState('')
  return (
    <main className="mx-auto max-w-3xl bg-white p-6">
      <output>v{version}</output>
      <button
        className="ml-4"
        onClick={async () => {
          const response = await window.mailApi.messages.detail(sample)
          if (response.ok) setData(response.value)
          else setError(response.error.code)
        }}
      >
        读取隔离样本
      </button>
      {data && <ReadingPane message={data} />}
      {error && <p role="alert">{error}</p>}
    </main>
  )
}
