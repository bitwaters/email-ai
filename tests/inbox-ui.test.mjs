import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secureLaunch } from './secure-launch.mjs'

test('收件箱 · 同步缺口可见、原位重试、风险与正文隔离', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-inbox-'))
  const { page, close } = await secureLaunch(profile, '--relay-test-gap')
  t.after(async () => {
    await close()
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  })
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const add = async () => {
    for (const name of ['测试收发连接', '下一步', '跳过 AI 并完成']) await click(name)
  }
  await add()
  await click('添加邮箱')
  await add()
  await page.getByRole('button', { name: /^全部邮箱/ }).click()
  await page.locator('.letter').nth(14).waitFor()
  await page
    .frameLocator('iframe[title="邮件正文"]')
    .getByText('现场请继续按 R3', { exact: false })
    .waitFor()
  await page.getByText('尚未下载', { exact: true }).waitFor()
  const selected = page.locator('.letter[aria-current=true]')
  const first = await selected.innerText()
  await click('同步状态')
  await page.getByText(/下载失败，待重试/).waitFor()
  await click('重试')
  await page.getByText('已同步', { exact: true }).last().waitFor()
  await click('关闭')
  await page.locator('.letter').nth(15).waitFor()
  assert.equal(await selected.innerText(), first)
  if (process.env.RELAY_INBOX_SCREENSHOT)
    await page.screenshot({ path: process.env.RELAY_INBOX_SCREENSHOT })
  assert.ok(await page.getByRole('button', { name: '移至回收站', exact: true }).isEnabled())
  const forged = await page.evaluate(async () => {
    const list = await window.mailApi.messages.list({})
    const { accountId, id, revision } = list.value.items[0]
    return window.mailApi.messages.change({
      action: 'trash',
      items: [{ accountId, id, revision }],
      intentId: crypto.randomUUID(),
      approvalId: crypto.randomUUID()
    })
  })
  assert.equal(forged.error.code, 'POLICY')
  assert.equal(await page.locator('.letter').count(), 16)
  await click('下载')
  await page.getByText(/已下载 · 未检查/).waitFor()
  await click('清缓存')
  await page.getByText('尚未下载', { exact: true }).waitFor()
  await click('下载')
  await click('固定')
  await page.getByText(/已固定/).waitFor()
  assert.equal(await page.getByRole('button', { name: '清缓存' }).count(), 0)
  await click('预览')
  await page
    .frameLocator('iframe[title="附件预览"]')
    .getByText(/MEP-B2-R03/)
    .waitFor()
  await click('关闭预览')
  await click('归档到本机')
  await page.locator('.letter').filter({ hasText: 'B2 地下室' }).waitFor({ state: 'detached' })
  await click('本地归档')
  await page.getByRole('heading', { name: 'B2 地下室图纸复核 · R4' }).waitFor()
  await click('取消归档')
  await page.locator('.letter').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: /全部邮箱/ }).click()
  await page.locator('.letter').nth(15).waitFor()
  await click('下一封')
  await page.getByRole('heading', { name: '发票核对与报销进度' }).waitFor()
  await click('上一封')
  await page.locator('.letter').filter({ hasText: 'DHL 通知' }).click()
  await page.locator('.risk').first().waitFor()
  await page.getByLabel('更多操作').click()
  await click('标记诈骗并隔离')
  await page.getByText(/正文和附件预览已暂停/).waitFor()
  await page.getByLabel('更多操作').click()
  await click('标记误报')
  await page.getByText(/已标记误报/).waitFor()
  await click('已发送')
  await page.getByRole('heading', { name: 'Re: 现场记录' }).waitFor()
  assert.equal(await page.locator('.letter').count(), 2)
  await page.locator('.mailbox').last().click()
  await page.locator('.letter').nth(6).waitFor()
  assert.equal(await page.locator('.letter').count(), 7)
})
