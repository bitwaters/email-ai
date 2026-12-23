import DOMPurify from 'dompurify'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DraftView } from '../../shared/writing'
export function Receipt({
  d,
  view,
  back,
  children
}: {
  d: DraftView
  view: { html: string; text: string }
  back: () => void
  children?: ReactNode
}) {
  const [plain, setPlain] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const { accountId, id, revision, envelope: e } = d
  const [missing, fail] = useState(false)
  useEffect(() => {
    if (!body.current) return
    const safe = DOMPurify.sanitize(view.html, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS:
        'p h1 h2 h3 br div span strong em s u ol ul li blockquote hr a table thead tbody tr th td img'.split(
          ' '
        ),
      ALLOWED_ATTR: ['style', 'colspan', 'rowspan', 'src', 'alt', 'width', 'href', 'start']
    })
    if (!safe) {
      fail(true)
      return
    }
    const urls: string[] = []
    let dead = false
    for (const a of safe.querySelectorAll('a')) {
      a.title = a.href
      a.removeAttribute('href')
      a.style.color = '#0562b7'
      a.style.textDecoration = 'underline'
    }
    for (const img of safe.querySelectorAll('img')) {
      const partId = /^cid:([a-f0-9-]+)@relay\.local$/.exec(img.getAttribute('src') ?? '')?.[1]
      img.removeAttribute('src')
      if (partId)
        void window.mailApi.composer
          .picture({ draft: { accountId, id, revision }, partId })
          .then((r) => {
            if (dead) return
            if (!r.ok) return fail(true)
            const url = URL.createObjectURL(
              new Blob([Uint8Array.from(r.value.bytes)], { type: r.value.mime })
            )
            urls.push(url)
            img.src = url
          })
    }
    body.current.replaceChildren(safe)
    return () => {
      dead = true
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [view])
  return (
    <section className="receipt compose-frame" aria-label="收件人视图">
      <header>
        <button onClick={back}>返回编辑</button>
        <h2>收件人视图</h2>
        <button onClick={() => setPlain(!plain)}>{plain ? '显示格式' : '查看纯文本'}</button>
      </header>
      <div className="receipt-scroll">
        <h2>{e.subject || '（无主题）'}</h2>
        <p>发件人　{e.identityId}</p>
        {(['to', 'cc'] as const).map(
          (role) =>
            e[role].length > 0 && (
              <p key={role}>
                {role === 'to' ? '收件人' : '抄送'}　{e[role].map((a) => a.address).join('，')}
              </p>
            )
        )}
        <div className="receipt-body" ref={body} hidden={plain} />
        {plain && <pre>{view.text}</pre>}
        {missing && <p role="alert">图片读取失败，请返回检查</p>}
        {d.parts
          .filter((f) => !f.inline)
          .map((f) => (
            <p key={f.id}>
              附件　{f.name} · {f.bytes} B
            </p>
          ))}
      </div>
      {!!e.bcc.length && (
        <p className="bcc-note">仅发件人可见 · 密送　{e.bcc.map((a) => a.address).join('，')}</p>
      )}
      {children}
    </section>
  )
}
