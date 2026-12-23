import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secureLaunch } from './secure-launch.mjs'
test('3.6 C01 打开外语信自动双语，列表原主题与摘要、收据、撤权和切换', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'relay-brief-'))
  const app = await secureLaunch(folder),
    p = app.page
  t.after(async () => {
    await app.close()
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  })
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  await p.getByLabel('模拟邮箱地址').fill('cases@example.test')
  for (const action of ['测试收发连接', '下一步', '跳过 AI 并完成']) await click(action)
  await p.getByRole('button', { name: /^全部邮箱/ }).click()
  const frame = p.frameLocator('iframe[title="邮件正文"]')
  const sentence = 'Les 200 cartons seront-ils expédiés mercredi prochain ?'
  await frame.getByText(sentence).waitFor()
  const toggle = async (state) => {
    await click('设置')
    await click('AI 与翻译')
    await p.getByLabel('启用本机模拟模型').click()
    await p.getByText('此邮箱的语言设置已保存').waitFor()
    assert.equal(await p.getByLabel('启用本机模拟模型').isChecked(), state)
    await click('关闭')
  }
  await toggle(true)
  const title = p.locator('.body-view h2')
  const brief = p.locator('.brief')
  await brief.getByText(/折扣是否按含税/).waitFor()
  assert.match(await title.innerText(), /Facture/)
  assert.ok((await p.locator('.letter').first().innerText()).includes('核对发票折扣与发货安排'))
  await frame.getByText('200 箱是否会在下周三发出？').waitFor()
  await frame.getByText(sentence).first().waitFor()
  if (process.env.RELAY_BRIEF_SCREENSHOT)
    await p.screenshot({ path: process.env.RELAY_BRIEF_SCREENSHOT })
  await click('原文')
  await p.waitForFunction(() => document.querySelector('iframe').src.endsWith('/body'))
  await frame.getByText(sentence).first().waitFor()
  await click('译文')
  await frame.getByText('200 箱是否会在下周三发出？').waitFor()
  assert.equal(await frame.getByText(sentence).count(), 0)
  await click('左右对照')
  await frame.locator('.side').first().waitFor()
  const pos = () => p.locator('.paper').evaluate((e) => e.scrollTop)
  await p.locator('.paper').evaluate((e) => (e.scrollTop = 36))
  const scroll = await pos()
  assert.ok(scroll > 0)
  await p.getByText(/查看原文依据/).click()
  assert.equal(await pos(), scroll)
  await p.locator('.letter').filter({ hasText: 'Stripe' }).click()
  await brief.getByText(/扣款成功/).waitFor()
  assert.equal(await brief.locator('p').count(), 0)
  await toggle(false)
  await brief.waitFor({ state: 'detached' })
  await frame.getByText('USD 29.00 has been charged. No action required.').waitFor()
  assert.match(await title.innerText(), /Your receipt/)
  assert.equal(await p.locator('.read-languages').count(), 0)
})
