import { app, ipcMain, utilityProcess, type BrowserWindow, type UtilityProcess } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { ownsSample, reference, reply, type Detail, type Ref } from '../shared/messages'
import type { Result } from '../../docs/v1.4/contracts/mail-api'

type Response = Result<Detail>
function failed(code: 'POLICY' | 'INPUT' | 'UNAVAILABLE'): Response {
  const reason = { POLICY: '无法访问此邮件', INPUT: '请求参数有误', UNAVAILABLE: '后台连接已中断' }
  return { ok: false, error: { code, reason: reason[code], correlationId: randomUUID() } }
}

export function serveMessages(trusted: () => BrowserWindow | undefined, url: string) {
  let worker: UtilityProcess | undefined
  let quitting = false
  let generation = 0
  const probe = app.commandLine.hasSwitch('relay-probe-worker')
  // Only one authorized sample exists. Duplicate reads share the active lease.
  let active: { ticket: string; promise: Promise<Response>; finish: (r: Response) => void } | undefined

  function startWorker() {
    const child = utilityProcess.fork(join(__dirname, 'worker.js'), [], { serviceName: 'Relay Mail' })
    worker = child
    const instance = ++generation
    child.on('message', (data) => {
      if (worker !== child || !active || active.ticket !== data?.ticket) return
      if (data.kind === 'claimed') {
        if (probe) console.log('probe claim', instance, child.pid)
        return
      }
      const parsed = reply.safeParse(data)
      const message = parsed.data?.message
      active.finish(
        message && ownsSample(message) ? { ok: true, value: message } : failed('UNAVAILABLE')
      )
    })
    child.once('exit', () => {
      if (worker !== child) return
      if (probe) console.log('probe exit', instance)
      worker = undefined
      active?.finish(failed('UNAVAILABLE'))
      const win = trusted()
      if (!quitting && win && !win.isDestroyed() && win.webContents.getURL() === url)
        win.webContents.send('sync:disconnected')
    })
    if (probe) child.postMessage({ kind: 'probe', hold: instance === 1 })
    return child
  }

  function read(ref: Ref) {
    if (active) return active.promise
    const child = worker ?? startWorker()
    const ticket = randomUUID()
    const { promise, resolve } = Promise.withResolvers<Response>()
    const timer = setTimeout(() => {
      // A timeout alone is not proof that the old worker is gone.
      if (worker === child && active?.ticket === ticket) child.kill()
    }, 15000)
    active = {
      ticket,
      promise,
      finish(result) {
        clearTimeout(timer)
        active = undefined
        resolve(result)
      }
    }
    child.postMessage({ ticket, ref })
    return promise
  }

  app.once('before-quit', () => {
    quitting = true
    worker?.kill()
  })
  ipcMain.handle('messages:detail', (event, input: unknown): Promise<Response> | Response => {
    const window = trusted()
    if (
      !window ||
      window.isDestroyed() ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame.url !== url
    )
      return failed('POLICY')
    const parsed = reference.safeParse(input)
    if (!parsed.success) return failed('INPUT')
    if (!ownsSample(parsed.data)) return failed('POLICY')
    return quitting ? failed('UNAVAILABLE') : read(parsed.data)
  })
}
