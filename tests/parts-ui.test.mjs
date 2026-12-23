import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { editorKeys, writeApp } from './write-app.mjs'
test('C15 插入附件、粘贴图片、拖放、替换、等比缩放，源文件移走后密文库恢复', async (t) => {
  const c = await writeApp(t)
  const { click } = c
  let p = c.page
  const file = join(c.profile, '现场记录.txt')
  await writeFile(file, '2026-0412 · 200 箱')
  await click('新建邮件')
  await p.getByLabel('主题', { exact: true }).fill('现场记录复核')
  await p.locator('.rich-host .tiptap').fill('现场已收到 200 箱。')
  await p.getByLabel('选择附件').setInputFiles(file)
  await p.getByRole('button', { name: '移除 现场记录.txt' }).waitFor()
  await rename(file, file + '.moved')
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
  const image = () => p.locator('.rich-host img')
  await image().click()
  await p
    .getByLabel('选择替换图片')
    .setInputFiles({ name: '现场.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await p.getByAltText('现场.png').click()
  await p.getByLabel('图片宽度').fill('160')
  await p.locator('.compose-frame').evaluate((el) => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(['200 箱'], '拖入.txt', { type: 'text/plain' }))
    el.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
  })
  await click('移除 拖入.txt')
  await p.getByText(/已保存 · v/).waitFor()
  p = await c.restart(true)
  await click('草稿')
  await p.getByRole('button', { name: /现场记录复核/ }).click()
  await p.getByRole('button', { name: '移除 现场记录.txt' }).waitFor()
  await p.waitForFunction(() => document.querySelector('.rich-host img')?.naturalWidth === 1)
  assert.equal(await image().getAttribute('width'), '160')
  assert.equal(await image().getAttribute('alt'), '现场.png')
  assert.match(await p.locator('.tiptap').innerText(), /200 箱/)
  await image().click()
  await click('删除图片')
  assert.equal(await image().count(), 0)
})
