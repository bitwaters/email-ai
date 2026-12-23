import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch, executablePath } from './launch.mjs'
import manifest from '../package.json' with { type: 'json' }

test('空白用户目录显示构建版本，窗口启用沙箱与上下文隔离', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-test-'))
  assert.deepEqual(await readdir(profile), [])
  let desktop
  t.after(async () => {
    await desktop?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  })
  desktop = await launch(profile, '--relay-probe-sample')
  const page = await desktop.firstWindow({ timeout: 10000 })
  assert.equal(await page.title(), '往来 · Relay')
  assert.equal(await page.locator('output').innerText({ timeout: 5000 }), 'v' + manifest.version)
  assert.equal(await desktop.evaluate(({ app }) => app.getVersion()), manifest.version)
  assert.equal(await desktop.evaluate(({ app }) => app.isPackaged), Boolean(executablePath))
  assert.equal(
    await page.evaluate(() => typeof require === 'undefined' && typeof process === 'undefined'),
    true
  )
  const prefs = await desktop.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    // DOM readiness can precede the first composited frame.
    if (!win.isVisible()) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('窗口未显示')), 8000)
        win.once('show', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    const { sandbox, contextIsolation, nodeIntegration } = win.webContents.getLastWebPreferences()
    return { sandbox, contextIsolation, nodeIntegration, visible: win.isVisible() }
  })
  assert.deepEqual(prefs, {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    visible: true
  })
  await t.test('仅主窗口能经受限接口读取合成邮件', async () => {
    await page.getByText('材料进场与发票核对').waitFor({ timeout: 8000 })
    const ref = { accountId: 'local-demo', id: 'notice-0412' }
    const read = (input) => page.evaluate((arg) => window.mailApi.messages.detail(arg), input)
    const message = await read(ref)
    assert.equal(message.ok, true)
    assert.match(message.value.blocks[0].text, /200 箱.*INV-2026-0412/)
    assert.deepEqual(await page.evaluate(() => Object.keys(window.mailApi.messages)), ['detail'])
    assert.doesNotMatch(JSON.stringify(message), /secret|password|[\/]home[\/]|key|path/i)
    assert.equal((await read({ ...ref, path: '/tmp' })).error.code, 'INPUT')
    assert.equal((await read(null)).error.code, 'INPUT')
    assert.equal((await read({ ...ref, accountId: 'other' })).error.code, 'POLICY')
    assert.equal((await read({ ...ref, id: 'unknown' })).error.code, 'POLICY')
    const [foreign] = await Promise.all([
      desktop.waitForEvent('window', { timeout: 5000 }),
      desktop.evaluate(({ app, BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows()[0]
        const win = new BrowserWindow({
          show: false,
          webPreferences: {
            preload: app.getAppPath() + '/out/preload/index.js',
            sandbox: true,
            contextIsolation: true
          }
        })
        void win.loadURL(main.webContents.getURL())
      })
    ])
    await foreign.waitForURL(page.url(), { timeout: 5000 })
    const denied = await foreign.evaluate((input) => window.mailApi.messages.detail(input), ref)
    assert.equal(denied.error.code, 'POLICY')
    await foreign.close()
  })
  if (process.env.RELAY_TEST_SCREENSHOT)
    await page.screenshot({ path: process.env.RELAY_TEST_SCREENSHOT })
})

test('任务中途终止后台，确认退出后再由唯一实例重连', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-worker-'))
  const desktop = await launch(profile, '--relay-probe-worker')
  t.after(async () => {
    await desktop.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  })
  let events = ''
  desktop.process().stdout.on('data', (chunk) => {
    events += chunk
  })
  const page = await desktop.firstWindow()
  const waitFor = async (pattern) => {
    for (let i = 0; i < 100 && !pattern.test(events); i++) await new Promise((r) => setTimeout(r, 50))
    assert.match(events, pattern)
  }
  await waitFor(/probe claim 1 \d+/)
  const pid = Number(events.match(/probe claim 1 (\d+)/)[1])
  const workers = () =>
    desktop.evaluate(({ app }) =>
      app
        .getAppMetrics()
        .filter((p) => p.name === 'Relay Mail')
        .map((p) => p.pid)
    )
  assert.deepEqual(await workers(), [pid])
  const duplicate = page.evaluate(() =>
    window.mailApi.messages.detail({ accountId: 'local-demo', id: 'notice-0412' })
  )
  await page.waitForTimeout(100)
  process.kill(pid, 'SIGKILL')
  assert.equal((await duplicate).error.code, 'UNAVAILABLE')
  await page.getByRole('alert').waitFor({ timeout: 5000 })
  assert.deepEqual(await workers(), [])
  await page.getByRole('button', { name: '重新连接' }).click()
  await page.getByText('材料进场与发票核对').waitFor({ timeout: 5000 })
  await waitFor(/probe claim 2 \d+/)
  const newPid = Number(events.match(/probe claim 2 (\d+)/)[1])
  assert.notEqual(pid, newPid)
  assert.deepEqual(await workers(), [newPid])
  assert.deepEqual(events.match(/probe (?:claim|exit) \d+/g), [
    'probe claim 1',
    'probe exit 1',
    'probe claim 2'
  ])
})
