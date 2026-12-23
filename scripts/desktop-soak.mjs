// Execute 0.7 and the candidate in the same disposable OS keyring, sequentially.
import { secureLaunch } from '../tests/secure-launch.mjs'
import { main } from '../tests/native-decision.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtemp, rm, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
const seed = process.argv[2] === 'seed'
const profile = seed ? process.argv[3] : await mkdtemp(join(tmpdir(), 'relay-soak-'))
async function bytes(dir) {
  let total = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) total += await bytes(file)
    if (entry.isFile()) total += (await stat(file).catch(() => ({ size: 0 }))).size
  }
  return total
}
const metrics = []
async function run() {
  if (!seed) {
    const old = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'seed', profile], {
      env: { ...process.env, RELAY_TEST_BINARY: process.env.RELAY_PREVIOUS_BINARY },
      timeout: 60000
    })
    assert.equal(old.status, 0, old.stderr.toString())
  }
  const app = await secureLaunch(profile, '--inspect=0')
  const p = app.page
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  const version = await main(app, "process.mainModule.require('electron').app.getVersion()")
  try {
    if (seed) {
      assert.equal(version, process.env.RELAY_PREVIOUS_VERSION ?? '0.7.0')
      for (const n of ['测试收发连接', '下一步', '跳过 AI 并完成']) await click(n)
      await p.locator('.letter').first().waitFor()
      await click('新建邮件')
      await p.getByLabel('主题', { exact: true }).fill('升级保留校对稿')
      await p.locator('.rich-host .tiptap').fill('R3 有效，R4 未批准')
      await click('保存草稿')
      await p
        .getByText(/已保存 · v[1-9]/)
        .first()
        .waitFor()
      await click('关闭编辑器')
      await click('草稿')
      await p.getByRole('button', { name: /升级保留校对稿/ }).waitFor()
      if (process.env.RELAY_SEED_BACKUP) {
        const result = await p.evaluate(() =>
          window.mailApi.storage.backup({ mode: 'snapshot', includeVectors: false })
        )
        assert.ok(result.ok)
      }
      return
    }
    assert.equal(version, '0.8.0')
    await p.locator('.letter').first().waitFor()
    await click('草稿')
    await p.getByRole('button', { name: /升级保留校对稿/ }).click()
    assert.equal(await p.locator('.rich-host .tiptap').innerText(), 'R3 有效，R4 未批准')
    await click('关闭编辑器')
    await p.getByRole('button', { name: /^全部邮箱/ }).click()
    const start = performance.now()
    async function sample(label) {
      const values = await main(
        app,
        `process.mainModule.require('electron').app.getAppMetrics().map(x=>({kb:x.memory.workingSetSize,cpu:x.cpu.percentCPUUsage,mail:x.name==='Relay Mail'}))`
      )
      const result = await p.evaluate(() => window.mailApi.sync.status({}))
      assert.ok(result.ok)
      metrics.push({
        label,
        ms: Math.round(performance.now() - start),
        cpu: values.reduce((n, x) => n + x.cpu, 0),
        rssKiB: values.reduce((n, x) => n + x.kb, 0),
        mailKiB: values.find((x) => x.mail)?.kb,
        diskBytes: await bytes(join(profile, 'simulated')),
        sync: result.value.map((s) => ({ state: s.state, failed: s.failed }))
      })
    }
    await sample('upgrade')
    await wait(3000)
    await sample('idle')
    for (const event of ['suspend', 'resume']) {
      await main(app, `process.mainModule.require('electron').powerMonitor.emit('${event}')`)
      await wait(700)
      await sample(event)
    }
    for (const offline of [true, false]) {
      await p.context().setOffline(offline)
      await wait(1000)
      await sample(offline ? 'offline' : 'online')
    }
    const readMs = [],
      composeMs = []
    for (let n = 0; n < 40; n++) {
      const before = performance.now()
      await p
        .locator('.letter')
        .nth((n % 6) + 1)
        .click()
      await p.frameLocator('iframe[title="邮件正文"]').locator('body').waitFor()
      readMs.push(Math.round(performance.now() - before))
      if (n % 5 === 0) {
        const index = p.evaluate(async () => {
          const accounts = await window.mailApi.accounts.list()
          return window.mailApi.search.index({
            action: 'rebuildText',
            accountIds: accounts.value.map((a) => a.accountId)
          })
        })
        await sample('index')
        assert.equal((await index).ok, true)
      }
      const t = performance.now()
      await click('新建邮件')
      await p.locator('.rich-host .tiptap').fill('验收记录 ' + n)
      composeMs.push(Math.round(performance.now() - t))
      await click('关闭编辑器')
      if (n % 5 === 4) await sample('active')
    }
    for (let i = 0; i < 12; i++) {
      await wait(5000)
      await sample('idle-after')
    }
    const report = { version, previous: '0.7.0', upgradedDraft: true, readMs, composeMs, metrics }
    await writeFile(process.argv[2], JSON.stringify(report, null, 2))
    console.log(version, metrics.length, metrics.at(-1))
  } finally {
    await app.close()
  }
}
try {
  await run()
} finally {
  if (!seed) await rm(profile, { recursive: true, force: true, maxRetries: 4 })
}
