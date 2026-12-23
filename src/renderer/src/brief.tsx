import { useState, useEffect } from 'react'
import type { Brief } from '../../shared/language'
import type { Message } from '../../../docs/v1.4/contracts/mail-api'
export function useBriefs(items: Message[], revision: number) {
  const [summaries, set] = useState(new Map<string, Brief>())
  const [settings, refresh] = useState(0)
  useEffect(() => {
    const clear = () => {
      set(new Map())
      refresh((n) => n + 1)
    }
    window.addEventListener('relay:language', clear)
    window.addEventListener('relay:terms', clear)
    return () => {
      window.removeEventListener('relay:language', clear)
      window.removeEventListener('relay:terms', clear)
    }
  }, [])
  useEffect(() => {
    let active = true
    const tasks = Array.from(new Set(items.map((m) => m.accountId)))
    const run = async (accountId: string) => {
      const opt = await window.mailApi.ai.options({ accountId })
      if (!active || !opt.ok || !opt.value.enabled || !opt.value.analysis) return
      for (const { id, revision } of items.filter((m) => m.accountId === accountId)) {
        if (!active) return
        const r = await window.mailApi.ai.brief({ accountId, id, revision })
        if (!active) return
        const key = accountId + ':' + id
        set((old) => {
          const next = new Map(old)
          if (r.ok) next.set(key, r.value)
          else next.delete(key)
          return next
        })
      }
    }
    set(new Map())
    for (const a of tasks) void run(a)
    return () => {
      active = false
    }
  }, [items, revision, settings])
  return summaries
}
export function BriefView({ value }: { value?: Brief }) {
  if (!value) return null
  return (
    <div className="brief" aria-label="模拟摘要">
      <span>{value.category}</span> {value.title}
      {value.bullets.map((b, i) => (
        <p key={i}>{b}</p>
      ))}
      {value.items.length > 0 && (
        <details>
          <summary>查看原文依据 · {value.items.length}</summary>
          {value.items.map((i, n) => (
            <p key={n}>
              {i.action}　<q>{i.evidence[0]?.quote}</q>
            </p>
          ))}
        </details>
      )}
    </div>
  )
}
