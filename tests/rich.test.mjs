import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editorKeys, writeApp } from './write-app.mjs'
export const office = `<meta name="Generator" content="Microsoft Excel"><style>td{background:url(https://bad.invalid)}</style><table class=MsoTableGrid><tr><td style="color:rgb(0, 91, 171);mso-number-format:0.00" onclick="window.injection=true">INV-2026-0412</td><td>8 %</td></tr><tr><td>200 箱</td><td>15.00 kW</td></tr></table><script>window.injection=true</script><img src="https://bad.invalid/x"><a href="javascript:void(0)">危险链接</a>`
test('T2-02 C15 清洗 Office、保留表格数值和单位，格式、撤销、片段和输入法', async (t) => {
  const { page: p, click } = await writeApp(t)
  const net = []
  p.on('request', (r) => {
    if (/^https?:/.test(r.url())) net.push(r.url())
  })
  await click('新建邮件')
  const box = p.locator('.rich-host .tiptap')
  await p.getByLabel('收件人', { exact: true }).fill('c15@example.test')
  await p.getByLabel('主题', { exact: true }).fill('R03 · 现场材料复核')
  await box.click()
  await p.keyboard.type('R03')
  await p.keyboard.press('ControlOrMeta+a')
  await click('粗体')
  await p.getByLabel('字号', { exact: true }).selectOption('16pt')
  await p.getByLabel('字体', { exact: true }).selectOption('Georgia')
  assert.match(await box.innerHTML(), /16pt/)
  assert.match(await box.innerHTML(), /Georgia/)
  assert.equal(await box.locator('strong').innerText(), 'R03')
  await p.keyboard.press('ControlOrMeta+k')
  await p.getByLabel('链接地址').fill('javascript:alert(1)')
  await click('应用链接')
  assert.equal(await box.locator('a').count(), 0)
  await p.getByLabel('链接地址').fill('https://example.test/r03')
  await click('应用链接')
  assert.equal(await box.locator('a').getAttribute('href'), 'https://example.test/r03')
  await box.press(editorKeys.lineEnd)
  await p.keyboard.press('Enter')
  await click('固定片段')
  await click('您好，来信已收到，谢谢。')
  assert.match(await box.innerText(), /来信已收到/)
  await click('撤销')
  assert.doesNotMatch(await box.innerText(), /来信已收到/)
  await click('重做')
  assert.match(await box.innerText(), /来信已收到/)
  await box.press(editorKeys.lineEnd)
  await p.keyboard.press('Enter')
  await box.evaluate((el, html) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/html', html)
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }, office)
  assert.deepEqual(await box.locator('td').allInnerTexts(), [
    'INV-2026-0412',
    '8 %',
    '200 箱',
    '15.00 kW'
  ])
  assert.doesNotMatch(await box.innerHTML(), /injection|mso-|script|onclick|<img|bad.invalid/i)
  await box.locator('td').first().click()
  await click('表格')
  await click('加行')
  await click('加列')
  assert.equal(await box.locator('td').count(), 9)
  await box.locator('td').nth(4).click()
  await click('删行')
  await box.locator('td').nth(1).click()
  await click('删列')
  assert.equal(await box.locator('td').count(), 4)
  await click('收起')
  await box.evaluate((el) => {
    for (const ctrlKey of [true, false])
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey,
          isComposing: true,
          bubbles: true,
          cancelable: true
        })
      )
  })
  assert.equal(await p.locator('.composer [role=alert]').count(), 0)
  assert.equal(await p.getByRole('region', { name: '收件人视图' }).count(), 0)
  await box.press(editorKeys.end)
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  await p.locator('.rich-host .tiptap').press(editorKeys.lineEnd)
  await p.locator('.rich-host .tiptap').evaluate((el, png) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(
      new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], '粘贴.png', { type: 'image/png' })
    )
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }, png)

  await p.getByAltText('粘贴.png').waitFor()
  await p
    .getByLabel('选择附件')
    .setInputFiles({ name: '记录.txt', mimeType: 'text/plain', buffer: Buffer.from('200 箱') })
  await p.getByRole('button', { name: '移除 记录.txt' }).waitFor()
  await click('收件人视图')
  const view = p.locator('.receipt-body')
  await view.locator('img[src^="blob:"]').waitFor({ timeout: 5000 })
  assert.match(await view.innerHTML(), /16pt/)
  assert.match(await view.innerHTML(), /Georgia/)
  assert.deepEqual(
    (await view.locator('td').allInnerTexts()).map((s) => s.trim()),
    ['INV-2026-0412', '8 %', '200 箱', '15.00 kW']
  )
  assert.match(await p.locator('.receipt-scroll').innerText(), /记录.txt/)
  await click('查看纯文本')
  assert.match(await p.locator('.receipt pre').innerText(), /15.00 kW/)
  await click('返回编辑')
  assert.deepEqual(net, [])
})
