import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeApp } from './write-app.mjs'
test('T2-01 同一编辑器打开新建、回复、全部回复及转发，切入输入框时屏蔽快捷键', async (t) => {
  const { page, click } = await writeApp(t)
  const editor = page.getByRole('dialog', { name: '邮件编辑器' })
  for (const action of ['新建邮件', '回复', '全部回复', '转发']) {
    if (action === '全部回复') await page.keyboard.press('a')
    else await click(action)
    await editor.getByRole('heading', { name: action, exact: true }).waitFor()
    assert.equal(
      await editor.getByLabel('收件人', { exact: true }).inputValue(),
      action.includes('回复') ? 'design@example.test' : ''
    )
    if (action !== '新建邮件') {
      await click('查看原邮件')
      await editor.getByText(/现场请继续按 R3/).waitFor()
    }
    await click('关闭编辑器')
    await editor.waitFor({ state: 'detached' })
  }
  await page.keyboard.press('c')
  await editor.getByLabel('主题', { exact: true }).pressSequentially('cra')
  assert.equal(await editor.getByLabel('主题', { exact: true }).inputValue(), 'cra')
  assert.equal(await page.locator('dialog[open]').count(), 1)
  if (process.env.RELAY_WRITER_SCREENSHOT) {
    await editor.getByLabel('收件人', { exact: true }).fill('design@example.test')
    await editor.getByLabel('主题', { exact: true }).fill('B2 机电综合图 · R03 现场复核')
    await page.locator('.rich-host .tiptap').evaluate((el) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData(
        'text/html',
        '<p>设计组的同事，您好！</p><p>现场已按 <strong>R03 版图纸</strong> 复核地下二层的设备布置。请确认以下两项，方便我们安排下一步施工。</p><table><tr><th>位置</th><th>现场记录</th><th>待确认事项</th></tr><tr><td>东侧设备间</td><td>检修净宽 900 mm</td><td>是否满足检修要求</td></tr><tr><td>北侧走廊</td><td>风管下沿 2.40 m</td><td>是否需要调整标高</td></tr></table><p>现场记录见附件，谢谢。</p>'
      )
      el.focus()
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    })
    await page
      .getByLabel('选择附件')
      .setInputFiles({
        name: 'B2 现场复核记录.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('200 箱')
      })
    await page.getByRole('button', { name: '移除 B2 现场复核记录.txt' }).waitFor()
    await page.screenshot({ path: process.env.RELAY_WRITER_SCREENSHOT })
  }
})
test('T2-09 发件箱入口和复核选项，渲染器不能自己签发授权', async (t) => {
  const { page: p, click } = await writeApp(t)
  await click('发件箱')
  await p.getByText('暂无模拟发送记录').waitFor()
  await click('关闭')
  await click('新建邮件')
  await p.getByLabel('收件人', { exact: true }).fill('unit@example.test')
  await p.getByLabel('主题', { exact: true }).fill('测试')
  await click('收件人视图')
  assert.equal(await p.getByLabel('撤销期').inputValue(), '5')
  assert.equal(await p.getByRole('button', { name: '模拟发送' }).isEnabled(), true)
  const result = await p.evaluate(async () => {
    const [draft] = (await window.mailApi.composer.list({})).value.items
    const { accountId, id, revision } = draft
    return window.mailApi.composer.queue({
      draft: { accountId, id, revision },
      approvalId: crypto.randomUUID(),
      intentId: crypto.randomUUID(),
      checkId: crypto.randomUUID(),
      onReconnect: 'send'
    })
  })
  assert.equal(result.ok, false)
  assert.equal((await p.evaluate(() => window.mailApi.outbox.list({}))).value.items.length, 0)
})
