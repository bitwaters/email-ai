import { setTimeout as sleep } from 'node:timers/promises'
import { SyncFault } from './sync.ts'

const captions = {
  ready: '等待同步',
  running: '正在同步',
  completed: '同步完成',
  partial: '仍有邮件待补取',
  suspended: '已暂停',
  auth: '授权已过期，请重新授权',
  proxy: '代理不可用，未尝试直连',
  throttled: '服务限流，稍后重试',
  network: '网络连接中断',
  failed: '同步已停止，请检查后重试'
}
type State = keyof typeof captions
type Read = (signal: AbortSignal) => Promise<{ complete: boolean }>
type Pause = (ms: number, signal: AbortSignal) => Promise<void>
type Status = { state: State; reason: string; retryAt?: number; retries: number }
const backoff = [1000, 4000, 16000]

// Only for read-only sync. Each account owns one controller and retry budget.
export function accountReader(
  read: Read,
  wait: Pause = (ms, signal) => sleep(ms, undefined, { signal })
) {
  let status: Status = { state: 'ready', reason: captions.ready, retries: 0 }
  let current: Promise<Status> | undefined
  let active: AbortController | undefined
  let paused = false
  let blocked = false
  let deadline = 0
  function set(state: State, retries: number, retryAt?: number) {
    status = { state, reason: captions[state], retries, ...(retryAt ? { retryAt } : {}) }
    return status
  }
  async function run(signal: AbortSignal) {
    let retries = 0
    while (!signal.aborted) {
      try {
        if (deadline > Date.now()) await wait(deadline - Date.now(), signal)
        if (signal.aborted) break
        deadline = 0
        set('running', retries)
        const result = await read(signal)
        if (signal.aborted) break
        return set(result.complete ? 'completed' : 'partial', retries)
      } catch (e) {
        if (signal.aborted) break
        if (!(e instanceof SyncFault)) return set('failed', retries)
        if (e.message === 'AUTH') {
          blocked = true
          return set('auth', retries)
        }
        if (e.message === 'SUSPENDED') break
        const state =
          e.message === 'THROTTLED'
            ? 'throttled'
            : e.message === 'PROXY'
              ? 'proxy'
              : e.message === 'NETWORK'
                ? 'network'
                : null
        if (!state) return set('failed', retries)
        const delay = backoff[retries]
        if (delay === undefined) {
          deadline = e.retryAfter ? Date.now() + e.retryAfter : 0
          return set(state, retries)
        }
        const pause = Math.max(delay, e.retryAfter ?? 0)
        // Node timers overflow beyond ~24 days. Do not retry early.
        if (!Number.isSafeInteger(pause) || pause > 2147483647) return set('failed', retries)
        deadline = Date.now() + pause
        set(state, ++retries, deadline)
      }
    }
    return set('suspended', retries)
  }
  function start() {
    if (current) return current
    if (paused || blocked) return Promise.resolve(status)
    active = new AbortController()
    current = run(active.signal).finally(() => {
      current = undefined
      active = undefined
    })
    return current
  }
  return {
    start,
    status: () => ({ ...status }),
    suspend() {
      paused = true
      active?.abort()
      if (!blocked) set('suspended', status.retries)
    },
    async wake() {
      if (!paused) return status
      await current
      paused = false
      return start()
    },
    // Called by the owner only after a successful new authorization.
    reauthorized() {
      blocked = false
      return start()
    }
  }
}
