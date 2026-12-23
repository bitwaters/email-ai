import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import electron from 'electron'
import { chromium } from 'playwright-core'
import { executablePath } from './launch.mjs'

// Playwright's Electron loader forces a mock keychain. Attach to a directly
// launched, sandboxed Electron instead, using a disposable user directory.
export async function secureLaunch(profile, ...args) {
  const child = spawn(
    executablePath || electron,
    [
      ...(process.platform === 'linux' ? ['--disable-setuid-sandbox'] : []),
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + profile,
      ...args,
      ...(executablePath ? [] : ['.'])
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  const exited = once(child, 'exit')
  let inspector
  let browser
  async function close() {
    if (child.exitCode !== null || child.signalCode !== null) return
    await browser
      ?.contexts()[0]
      ?.pages()[0]
      ?.close()
      .catch(() => {})
    if (process.platform === 'darwin') child.kill()
    const timeout = setTimeout(() => child.kill('SIGKILL'), 4000)
    try {
      await exited
    } finally {
      clearTimeout(timeout)
    }
  }
  try {
    const endpoint = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Electron 调试端口未就绪')), 15000)
      let log = ''
      child.stderr.on('data', (chunk) => {
        log = (log + chunk).slice(-4096)
        if (args.includes('--inspect=0'))
          inspector ??= log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\w-]+)/)?.[1]
        const ws = log.match(
          /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/
        )
        if (ws) {
          clearTimeout(timer)
          resolve(ws[1])
        }
      })
      child.once('exit', () => {
        clearTimeout(timer)
        reject(Error('桌面程序已退出'))
      })
    })
    browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 })
    const context = browser.contexts()[0]
    for (let n = 0; n < 100 && !context.pages().length; n++) await sleep(50)
    const page = context.pages()[0]
    page.setDefaultTimeout(10000)
    // Start the wide-layout cases with a visible sidebar even on small CI displays.
    // Narrow-layout cases set their own viewport explicitly.
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.locator('output').waitFor()
    if (process.platform === 'win32') {
      await page.getByText('正在打开本地资料…', { exact: true }).waitFor({
        state: 'hidden',
        timeout: 25000
      })
      if (
        !args.includes('--relay-deny-unlock') &&
        (await page.getByText('无法解锁本地资料，请解锁系统密钥环后重试', { exact: true }).isVisible())
      )
        throw Error('LOCKED')
    }
    return {
      page,
      close,
      inspector,
      crash: async () => {
        // Windows terminates just the process identified by child.kill().
        // Crash this test's whole Electron tree before reopening its profile.
        if (process.platform === 'win32' && child.exitCode === null && child.signalCode === null) {
          execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'pipe' })
        } else child.kill('SIGKILL')
        await exited
      }
    }
  } catch (e) {
    await close()
    throw e
  }
}
