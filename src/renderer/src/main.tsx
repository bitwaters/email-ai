import { BodyProbe } from './reading'
import { Setup } from './setup'
import { useEffect, useState } from 'react'
import { sample } from '../../shared/messages'
import { createRoot } from 'react-dom/client'
import './style.css'
declare const __RELAY_VERSION__: string

function Probe() {
  const [response, setResponse] = useState<Awaited<ReturnType<typeof window.mailApi.messages.detail>>>()
  const [offline, setOffline] = useState(false)
  function read() {
    setOffline(false)
    setResponse(undefined)
    void window.mailApi.messages.detail(sample).then(setResponse)
  }
  useEffect(() => {
    const unsubscribe = window.mailApi.subscribe('sync', () => setOffline(true))
    read()
    return unsubscribe
  }, [])
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center px-8 py-10">
      <header className="mb-6 flex items-center gap-3">
        <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
          <rect width="44" height="44" rx="12" fill="#0075de" />
          <path d="M8 14l14 10 14-10v16H8z" fill="#fff" />
          <path d="M10 12h24l-12 9z" fill="#cfe9ff" />
        </svg>
        <h1 className="text-[26px] font-semibold tracking-tight text-black">
          往来
          <span className="ml-2 font-normal text-[#615d59]">Relay</span>
        </h1>
      </header>
      <section className="rounded-xl border border-[#e6e6e6] bg-white p-6 shadow-xs">
        <p className="mb-3 text-xs text-[#615d59]">本地测试邮件 · 未连接邮箱</p>
        {offline || (response && !response.ok) ? (
          <div role="alert" className="flex items-center justify-between">
            <span>后台连接已中断</span>
            <button onClick={read} className="rounded-md bg-[#0075de] px-3 py-2 text-sm text-white">
              重新连接
            </button>
          </div>
        ) : response?.ok ? (
          <>
            <h2 className="font-semibold">{response.value.subject}</h2>
            <p className="mt-2 text-sm">{response.value.blocks[0]?.text}</p>
          </>
        ) : (
          <p role="status">正在读取…</p>
        )}
      </section>
      <footer className="mt-4 text-xs text-[#615d59]">
        开发构建　<output>v{__RELAY_VERSION__}</output>
      </footer>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(
  location.search === '?probe=sample' ? (
    <Probe />
  ) : location.search === '?probe=body' ? (
    <BodyProbe version={__RELAY_VERSION__} />
  ) : (
    <Setup version={__RELAY_VERSION__} />
  )
)
