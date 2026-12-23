import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secureLaunch } from './secure-launch.mjs'

test('C19 Gmail 里搜索 163 发票，按账号和 ID 打开，断网隔离索引损坏并重建', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-find-'))
  let app = await secureLaunch(profile)
  t.after(async () => {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  })
  const click = (name) => app.page.getByRole('button', { name, exact: true }).click()
  for (let i = 0; i < 2; i++) {
    if (i) await click('添加邮箱')
    for (const action of ['测试收发连接', '下一步', '跳过 AI 并完成']) await click(action)
  }
  const page = app.page
  await page.locator('.letter').nth(15).waitFor()
  await page.locator('.mailbox').first().click()
  await page.locator('.letter').nth(8).waitFor()
  await page.locator('.letter').nth(4).click()
  const before = await page.locator('.letter[aria-current=true]').innerText()
  const beforeScroll = await page.locator('.rows').evaluate((el) => {
    el.scrollTop = 90
    return el.scrollTop
  })
  assert.ok(beforeScroll > 0)
  const list = await page.evaluate(() => window.mailApi.accounts.list())
  const [gmail, second] = list.value.map((a) => a.accountId)
  const expected = await page.evaluate(
    async (id) => (await window.mailApi.messages.list({ accountIds: [id] })).value.items[0],
    second
  )
  const search = async (text) => {
    const box = app.page.getByRole('textbox', { name: '搜索所有邮箱' })
    await box.fill(text)
    await box.press('Enter')
  }
  await page.context().setOffline(true)
  await page.getByText('离线', { exact: true }).waitFor()
  await search('412')
  await page.locator('.letter').filter({ hasText: '王敏' }).click()
  await page.getByRole('heading', { name: expected.subject }).waitFor()
  await page
    .frameLocator('iframe[title="邮件正文"]')
    .getByText(/INV-2026-0412/)
    .waitFor()
  const hit = await page.evaluate(
    async (accountIds) =>
      (
        await window.mailApi.search.query({
          text: '412',
          accountIds,
          localOnly: true,
          queryId: crypto.randomUUID()
        })
      ).value.items[0].source,
    [gmail, second]
  )
  assert.equal(hit.id, expected.id)
  assert.equal(hit.accountId, second)
  await page.getByLabel('搜索范围').selectOption(gmail)
  await page.getByText('本机未找到匹配邮件').waitFor()
  await click('清除搜索')
  await page.locator('.letter').nth(8).waitFor()
  assert.equal(await page.locator('.letter[aria-current=true]').innerText(), before)
  await page.waitForFunction((y) => document.querySelector('.rows').scrollTop === y, beforeScroll)
  await app.close()
  await writeFile(join(profile, 'simulated', 'search.db'), Buffer.alloc(16384, 1))
  app = await secureLaunch(profile)
  await app.page.locator('.letter').nth(15).waitFor()
  await app.page.locator('.letter').filter({ hasText: 'B2 地下室' }).click()
  await app.page
    .frameLocator('iframe[title="邮件正文"]')
    .getByText(/现场请继续按 R3/)
    .waitFor()
  await search('412')
  await app.page.getByText(/搜索索引不可用/).waitFor()
  await click('清除搜索')
  await app.page.locator('.letter').nth(15).waitFor()
  assert.match(await app.page.locator('.letter[aria-current=true]').innerText(), /B2 地下室/)
  await app.page
    .frameLocator('iframe[title="邮件正文"]')
    .getByText(/现场请继续按 R3/)
    .waitFor()
  await search('412')
  await click('重建搜索索引')
  await app.page.locator('.letter').filter({ hasText: '王敏' }).click()
  await app.page.getByRole('heading', { name: expected.subject }).waitFor()
})
