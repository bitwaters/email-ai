import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeApp } from './write-app.mjs'
test('T2-03 停输落盘，强退后恢复，关闭编辑器与窗口立即保存', async (t) => {
  const client = await writeApp(t)
  let p = client.page
  const { click } = client
  const subject = () => p.getByLabel('主题', { exact: true })
  const body = () => p.locator('.rich-host .tiptap')
  await click('新建邮件')
  await subject().fill('工程周报')
  await body().fill('钢筋 100 t')
  await p.getByText('已保存 · v1', { exact: true }).waitFor()
  await body().fill('未到保存时间')
  p = await client.restart(true)
  await click('草稿')
  await p.getByRole('button', { name: /工程周报/ }).click()
  assert.equal(await body().innerText(), '钢筋 100 t')
  await subject().fill('第二版')
  await click('关闭编辑器')
  await click('草稿')
  await p.getByRole('button', { name: /第二版/ }).click()
  await subject().fill('第三版')
  await p.getByText('尚未保存', { exact: true }).waitFor()
  await p.evaluate(() => window.close())
  await p.waitForEvent('close', { timeout: 10000 }).catch((e) => {
    if (!p.isClosed()) throw e
  })
  p = await client.restart()
  await click('草稿')
  const list = await p.evaluate(() => window.mailApi.composer.list({}))
  assert.equal(list.value.items[0].subject, '第三版')
  await p.getByRole('button', { name: /第三版/ }).click()
  assert.equal(await body().innerText(), '钢筋 100 t')
})
