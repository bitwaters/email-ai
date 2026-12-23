import { useEffect, useRef, useState } from 'react'
import { fontDefaults, type DraftView } from '../../shared/writing'
const api = window.mailApi.composer
export function useDraft(initial: DraftView) {
  const [d, set] = useState(() => {
    if (initial.revision) return initial
    try {
      const fmt = fontDefaults.safeParse(JSON.parse(localStorage.getItem('composeDefaults') || 'null'))
      if (fmt.success) return { ...initial, editor: { ...initial.editor, ...fmt.data } }
    } catch {}
    return initial
  })
  const current = useRef(d)
  const unsaved = useRef(false)
  const timer = useRef<number>(undefined)
  const pending = useRef<Promise<boolean> | undefined>(undefined)
  const active = useRef<Promise<boolean> | undefined>(undefined)
  const [state, update] = useState('')
  const [failed, failure] = useState(false)
  const [status, display] = useState(d.revision ? '已保存 · v' + d.revision : '')
  function replace(next: DraftView) {
    current.current = next
    set(next)
    unsaved.current = false
    failure(false)
    update('')
    display('已保存 · v' + next.revision)
  }
  function change(next: DraftView) {
    if (next.id === current.current.id) next = { ...next, revision: current.current.revision }
    current.current = next
    set(next)
    unsaved.current = true
    display('尚未保存')
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), 2000)
  }
  function flush(force = false): Promise<boolean> {
    if (active.current) return active.current.then((ok) => (ok ? flush(force) : false))
    if (!unsaved.current && (!force || current.current.revision > 0)) return Promise.resolve(true)
    window.clearTimeout(timer.current)
    const { original, identities, parts, ...payload } = current.current
    display('正在保存…')
    const job = api
      .save(payload)
      .then((result) => {
        if (!result.ok) {
          failure(true)
          display('保存失败')
          update(
            result.error.code === 'CONFLICT'
              ? '草稿已有更新，当前修改仍保留，请另存副本'
              : result.error.code === 'INPUT'
                ? '草稿格式或长度无效，请检查后重试'
                : '本地写入失败，请检查剩余空间并重试'
          )
          return false
        }
        const latest = current.current
        const changed =
          latest.editor !== payload.editor ||
          latest.envelope !== payload.envelope ||
          latest.privateState !== payload.privateState ||
          latest.attachments !== payload.attachments
        const next = { ...latest, revision: result.value.revision }
        current.current = next
        set(next)
        unsaved.current = changed
        failure(false)
        update('')
        display(changed ? '尚未保存' : '已保存 · v' + next.revision)
        return true
      })
      .catch(() => {
        failure(true)
        display('保存失败')
        update('保存被中断，请重试')
        return false
      })
      .finally(() => {
        active.current = undefined
      })
    active.current = job
    return job.then((ok) => (ok && unsaved.current ? flush() : ok))
  }
  useEffect(() => {
    const save = () => void flush()
    const unload = (e: BeforeUnloadEvent) => {
      if (!unsaved.current && !active.current && !pending.current) return
      e.preventDefault()
      e.returnValue = false
      void (pending.current ?? flush()).then((ok) => {
        if (ok) window.close()
      })
    }
    window.addEventListener('beforeunload', unload)
    window.addEventListener('blur', save)
    const stop = api.onFlush(() => pending.current ?? flush())
    return () => {
      stop()
      window.removeEventListener('beforeunload', unload)
      window.clearTimeout(timer.current)
      window.removeEventListener('blur', save)
    }
  }, [])
  return { d, current, pending, change, replace, flush, failed, status, state }
}
