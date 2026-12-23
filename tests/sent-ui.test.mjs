import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeApp } from './write-app.mjs'
import { nativeDecision, main } from './native-decision.mjs'

test('双账号 163 异常回复地址、密送和模拟实收，重开 Sent 正文只有一份', async (t) => {
  const c = await writeApp(t, '--inspect=0')
  const { click, page: p } = c
  for (const action of ['添加邮箱', '测试收发连接', '下一步', '跳过 AI 并完成']) await click(action)
  await p.locator('.letter').nth(15).waitFor()
  await p.locator('.letter').filter({ hasText: '收款资料更新' }).click()
  await p.getByRole('button', { name: '回复', exact: true }).click()
  const editor = p.locator('.composer')
  await editor.getByText(/回复地址不同/).waitFor()
  assert.equal(await editor.getByLabel('收件人', { exact: true }).inputValue(), '')
  assert.match(await editor.getByLabel('发件身份').inputValue(), /163@example.test/)
  await click('回复到 payment@example.test')
  await click('抄送 / 密送')
  await editor.getByLabel('密送', { exact: true }).fill('private@example.test')
  await editor.getByLabel('主题', { exact: true }).fill('核对资料 · R07')
  await p.locator('.rich-host .tiptap').fill('仅核对信息，不改变付款资料。')
  await click('收件人视图')
  assert.match(await p.locator('.warnings').innerText(), /Reply-To/)
  assert.match(await p.locator('.bcc-note').innerText(), /private@example.test/)
  assert.doesNotMatch(await p.locator('.receipt-scroll').innerText(), /private@example.test/)
  await p.getByLabel('撤销期').selectOption('0')
  await nativeDecision(c)
  await click('模拟发送')
  await p.getByText('请求已接受', { exact: true }).waitFor({ timeout: 15000 })
  await p.getByText('副本 · 已保存').waitFor()
  const approval = await main(c, 'globalThis.lastQuestion')
  assert.match(approval.detail, /密送 private@example.test/)
  await click('关闭')
  const page = await c.restart()
  await click('已发送')
  const sent = page.locator('.letter').filter({ hasText: '核对资料 · R07' })
  await sent.first().waitFor()
  assert.equal(await sent.count(), 1)
  await sent.first().click()
  await page
    .frameLocator('iframe[title="邮件正文"]')
    .getByText(/仅核对信息/)
    .waitFor()
  const result = await page.evaluate(() => window.mailApi.outbox.list({}))
  assert.deepEqual(
    result.value.items[0].results.map((r) => r.address),
    ['payment@example.test', 'private@example.test']
  )
})
