import { Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Saved, Hit } from '../../shared/search'
import { conditions } from '../../shared/conditions'
import './search.css'
const service = window.mailApi.search
export function Snippet({ hit }: { hit?: Hit }) {
  if (!hit) return null
  const { field, locator, snippet, highlight, coverage } = hit
  const i = highlight ? snippet.toLowerCase().indexOf(highlight.toLowerCase()) : -1
  return (
    <span className="snippet" title={[locator, snippet, ...(coverage ?? [])].join(' · ')}>
      {field} ·{' '}
      {i >= 0 && highlight ? (
        <>
          {snippet.slice(0, i)}
          <mark>{snippet.slice(i, i + highlight.length)}</mark>
          {snippet.slice(i + highlight.length)}
        </>
      ) : (
        snippet
      )}
    </span>
  )
}
export function Lookup({
  query,
  submit,
  ids,
  restore,
  pick
}: {
  query: string
  submit: (text: string) => void
  ids: string[]
  restore: (q: Saved['query']) => void
  pick: (h: Hit, q: string) => void
}) {
  const [opened, open] = useState(false)
  const [saved, setSaved] = useState<Saved[]>([])
  const [hits, show] = useState<Hit[]>([])
  const scope = ids.join(',')
  useEffect(() => {
    if (!opened) return
    let active = true
    void service.saved({}).then((r) => {
      if (active) setSaved(r.ok ? r.value : [])
    })
    return () => {
      active = false
    }
  }, [opened, scope])
  const [text, write] = useState(query)
  const input = useRef<HTMLInputElement>(null)
  const { warning, suggestion } = conditions(text)
  useEffect(() => {
    show([])
    if (!opened || !text.trim() || suggestion || warning || !scope) return
    let active = true
    const timer = setTimeout(() => {
      void service
        .query({
          text,
          queryId: crypto.randomUUID(),
          accountIds: scope.split(','),
          localOnly: true,
          limit: 5
        })
        .then((r) => {
          if (active && r.ok) show(r.value.items)
        })
    }, 240)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [text, scope, opened, suggestion, warning])
  useEffect(() => {
    write(query)
  }, [query])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        ['f', 'k'].includes(e.key.toLowerCase()) &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  return (
    <form
      role="search"
      onFocus={() => open(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          open(false)
          show([])
        }
      }}
      className="lookup"
      onSubmit={(e) => {
        e.preventDefault()
        if (warning) return
        if (suggestion) {
          write(suggestion)
          input.current?.select()
          return
        }
        open(false)
        submit(text.trim())
        input.current?.blur()
      }}
    >
      <Search />
      <input
        ref={input}
        type="text"
        placeholder="搜索所有邮箱"
        aria-label="搜索所有邮箱"
        maxLength={512}
        autoComplete="off"
        value={text}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            write('')
            submit('')
            input.current?.blur()
          }
        }}
      />
      {opened && (suggestion || warning || hits.length > 0 || (!text && saved.length > 0)) && (
        <div className="find-menu" onMouseDown={(e) => e.preventDefault()}>
          {warning && <p>{warning}</p>}
          {suggestion && (
            <button type="button" onClick={() => write(suggestion)}>
              编辑条件 · {suggestion}
            </button>
          )}
          {!text &&
            saved.map((s) => (
              <div key={s.id}>
                <button
                  type="button"
                  onClick={() => {
                    restore(s.query)
                    write(s.query.text)
                    open(false)
                    input.current?.blur()
                  }}
                >
                  已保存 · {s.name}
                </button>
                <button
                  type="button"
                  aria-label={'删除搜索 ' + s.name}
                  onClick={async () => {
                    if ((await service.forget({ id: s.id })).ok)
                      setSaved(saved.filter((x) => x.id !== s.id))
                  }}
                >
                  <X />
                </button>
              </div>
            ))}
          {!!hits.length && (
            <>
              <small>本机结果 · 回车查看全部</small>
              {hits.map((h) => (
                <button
                  type="button"
                  key={h.source.accountId + h.source.id}
                  onClick={() => {
                    open(false)
                    input.current?.blur()
                    pick(h, text.trim())
                  }}
                >
                  <span>
                    <strong>{h.source.subject}</strong>
                    <Snippet hit={h} />
                  </span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
      {query || text ? (
        <button
          type="button"
          aria-label="清除搜索"
          onClick={() => {
            write('')
            open(false)
            submit('')
          }}
        >
          <X />
        </button>
      ) : (
        <kbd>{navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>
      )}
    </form>
  )
}

export function SearchTools({
  value,
  apply
}: {
  value: Saved['query']
  apply: (q: Saved['query']) => void
}) {
  const [msg, say] = useState('')
  const details = useRef<HTMLDetailsElement>(null)
  const { text } = value
  const read = (k: string) =>
    text.match(new RegExp('(?:^|\\s)' + k + ':("[^"]+"|\\S+)', 'i'))?.[1]?.replace(/^"|"$/g, '')
  return (
    <>
      <div className="search-tools">
        <button
          onClick={async () => {
            const r = await service.save({ name: text, query: value })
            say(r.ok ? '已保存' : r.error.reason)
          }}
        >
          保存搜索
        </button>
        <span role="status">{msg}</span>
      </div>
      <details ref={details}>
        <summary>筛选条件</summary>
        <form
          className="search-fields"
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            let next = text
              .replace(/(?:^|\s)(from|to|after|before|filetype|has|is):("[^"]+"|\S+)/gi, ' ')
              .trim()
            for (const [k, v] of data) {
              const s = String(v).trim()
              if (s) next += ' ' + k + ':' + (/\s/.test(s) ? '"' + s + '"' : s)
            }
            if (!next.trim() || next.length > 512 || conditions(next).warning) {
              say('请检查条件')
              return
            }
            apply({ ...value, text: next.trim() })
            details.current!.open = false
          }}
        >
          {Object.entries({ from: '发件人', to: '收件人', after: '从', before: '早于' }).map(
            ([k, v]) => (
              <label key={k}>
                {v}
                <input
                  name={k}
                  type={['after', 'before'].includes(k) ? 'date' : 'text'}
                  defaultValue={read(k)}
                  pattern='[^"]*'
                />
              </label>
            )
          )}
          <label>
            附件格式
            <select name="filetype" defaultValue={read('filetype')}>
              <option value="">不限</option>
              {Array.from(new Set(['pdf', 'docx', 'xlsx', 'txt', read('filetype')]))
                .filter(Boolean)
                .map((v) => (
                  <option key={v}>{v}</option>
                ))}
            </select>
          </label>
          <label>
            <input type="checkbox" name="has" value="attachment" defaultChecked={!!read('has')} /> 有附件
          </label>
          <label>
            <input
              type="checkbox"
              checked={value.localOnly}
              onChange={(e) => apply({ ...value, localOnly: e.target.checked })}
            />{' '}
            纯本地搜索
          </label>
          <label>
            <input type="checkbox" name="is" value="unread" defaultChecked={!!read('is')} /> 未读
          </label>
          <button>应用筛选</button>
        </form>
      </details>
    </>
  )
}
