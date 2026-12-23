import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secureLaunch } from './secure-launch.mjs'

test('首次接入、独立验证、跳过 AI、双账号加密重启', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-first-'))
  let app
  t.after(async () => {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  })
  app = await secureLaunch(profile)
  const { page } = app
  const click = (name) => page.getByRole('button', { name }).click()
  await page.locator('h1').waitFor()
  assert.equal(await page.locator('h1').innerText(), '添加第一个邮箱')
  if (process.env.RELAY_SETUP_SCREENSHOT)
    await page.screenshot({ path: process.env.RELAY_SETUP_SCREENSHOT })
  assert.equal(
    (
      await page.evaluate(() =>
        window.mailApi.accounts.authorize({ preset: 'gmail', address: 'me@real.invalid' })
      )
    ).error.code,
    'INPUT'
  )
  await page.getByLabel('发件人姓名').fill('测试小林')
  await click('测试收发连接')
  await page.getByRole('button', { name: '下一步' }).waitFor()
  await page.getByLabel('发件人姓名').fill('林一')
  await click('测试收发连接')
  await click('下一步')
  await click('跳过 AI 并完成')
  await page.getByText('lin.gmail@example.test', { exact: true }).waitFor()
  await click('添加邮箱')
  await click('163 邮箱')
  await page.locator('summary').click()
  await page.getByLabel('代理线路').selectOption('broken')
  await click('测试收发连接')
  await page.getByText('代理不可用', { exact: false }).first().waitFor()
  assert.equal(await page.getByRole('button', { name: '下一步' }).count(), 0)
  await page.getByLabel('代理线路').selectOption('system')
  await click('测试收发连接')
  await click('下一步')
  await click('跳过 AI 并完成')
  await page.getByText('lin.163@example.test', { exact: true }).waitFor()
  await click('添加邮箱')
  await click('自定义')
  const first = page.getByLabel('端口').first()
  await first.fill('999')
  await click('测试收发连接')
  await page.getByText('模拟服务未开通', { exact: false }).waitFor()
  assert.equal(await page.getByText('通过', { exact: true }).count(), 1)
  await page.getByLabel('加密方式').first().selectOption('starttls')
  await page.getByLabel('加密方式').last().selectOption('starttls')
  await click('测试收发连接')
  await click('下一步')
  await click('上一步')
  await click('取消')
  const codes = await page.evaluate(async () => {
    const api = window.mailApi.accounts
    const address = 'lin.gmail@example.test'
    const auth = await api.authorize({ preset: 'gmail', address })
    const input = {
      address,
      preset: 'gmail',
      provider: 'imap_smtp',
      ...auth.value,
      settings: {
        version: 1,
        storage: 'standard',
        retention: 'sync',
        profile: { version: 1, label: 'A', aliases: [], signature: '' },
        imap: { host: 'imap.example.test', port: 993, login: address, security: 'tls' },
        smtp: { host: 'smtp.example.test', port: 465, login: address, security: 'tls' }
      }
    }
    const before = (await api.save(input)).error.code
    await api.test(input)
    const changed = (await api.save({ ...input, settings: { ...input.settings, storage: 'full' } }))
      .error.code
    const duplicate = (await api.save(input)).error.code
    const replay = (await api.save(input)).error.code
    return [before, changed, duplicate, replay]
  })
  assert.deepEqual(codes, ['AUTH', 'AUTH', 'CONFLICT', 'AUTH'])
  await app.close()
  const raw = await readFile(join(profile, 'simulated', 'core.db'))
  assert.equal(raw.includes(Buffer.from('SQLite format')), false)
  assert.equal(raw.includes(Buffer.from('@example.test')), false)
  app = await secureLaunch(profile)
  await app.page.getByText('lin.gmail@example.test', { exact: true }).waitFor()
  const list = await app.page.evaluate(() => window.mailApi.accounts.list())
  assert.deepEqual(
    list.value.map((a) => a.address),
    ['lin.gmail@example.test', 'lin.163@example.test']
  )
  const folders = () =>
    app.page.evaluate(
      (id) => window.mailApi.accounts.folders({ accountId: id }),
      list.value[1].accountId
    )
  const before = await folders()
  assert.equal(before.value.find((f) => f.purpose === 'trash').name, '已删除')
  await app.page.getByRole('button', { name: '设置', exact: true }).click()
  await app.page.getByText('连接详情').last().click()
  await app.page.getByRole('button', { name: '重新测试连接' }).click()
  await app.page.getByText('收信通过 · 发信通过').waitFor()
  assert.deepEqual(await folders(), before)
  await app.page.getByRole('button', { name: '管理本机资料' }).click()
  const impact = app.page.getByRole('group', { name: '本机资料预览' })
  await impact.getByText('lin.163@example.test').waitFor()
  assert.match(await impact.innerText(), /草稿 0 份/)
  assert.equal(await impact.getByRole('button').first().innerText(), '断开并保留资料')
  const forged = await app.page.evaluate(async (accountId) => {
    const api = window.mailApi.accounts
    const {
      value: { planId }
    } = await api.inspectRemoval({ accountId })
    return api.remove({ accountId, planId, action: 'purgeLocal', approvalId: crypto.randomUUID() })
  }, list.value[1].accountId)
  assert.equal(forged.error.code, 'POLICY')
  assert.deepEqual(await app.page.evaluate(() => window.mailApi.accounts.list()), list)
  assert.ok(list.value[1].capabilities.includes('proxy:system'))
  assert.doesNotMatch(JSON.stringify(list), /token|secret|credential|password|path/i)
  await app.close()
  app = await secureLaunch(profile, '--relay-deny-unlock')
  await app.page.getByRole('alert').waitFor()
  assert.equal((await app.page.evaluate(() => window.mailApi.accounts.list())).error.code, 'LOCKED')
})
