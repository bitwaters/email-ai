import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeApp } from './write-app.mjs'
import { main, nativeDecision } from './native-decision.mjs'
export async function submit(c, delay = 5) {
  const { click, page: p } = c
  await click('新建邮件')
  await p.getByLabel('收件人', { exact: true }).fill('wu@example.test')
  await p.getByLabel('主题', { exact: true }).fill('工程量核对')
  await p.locator('.rich-host .tiptap').fill('请复核 200 箱')
  await click('收件人视图')
  await p.getByLabel('撤销期').selectOption(String(delay))
  assert.ok(await nativeDecision(c))
  await click('模拟发送')
  await p.getByRole('dialog', { name: '发件箱' }).waitFor()
  assert.match((await main(c, 'globalThis.lastQuestion')).detail, /收件人 wu@example.test/)
}
test('T2-09 单次原生决定入队，逐项撤销，回到草稿新版本', async (t) => {
  const c = await writeApp(t, '--inspect=0')
  await submit(c)
  await c.click('撤销回草稿')
  await c.page.getByText('已撤销', { exact: true }).waitFor()
  await c.click('关闭')
  await c.click('草稿')
  await c.page.getByRole('button', { name: /工程量核对/ }).click()
  await c.page.getByText('已保存 · v2').waitFor()
})
test('2.1b 正常受控提交后按输入法选词和发送快捷键，无新增检查或任务', async (t) => {
  const c = await writeApp(t, '--inspect=0'),
    { page: p, click } = c
  await submit(c, 0)
  await p.getByText('请求已接受', { exact: true }).waitFor()
  await click('关闭')
  await click('新建邮件')
  await p.getByLabel('收件人', { exact: true }).fill('wu@example.test')
  const box = p.locator('.rich-host .tiptap')
  await box.fill('核对')
  await box.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    for (const opt of [{}, { ctrlKey: true }, { metaKey: true }])
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          ...opt,
          key: 'Enter',
          bubbles: true,
          isComposing: true,
          cancelable: true
        })
      )
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  })
  assert.equal(await p.locator('.receipt').count(), 0)
  const sends = await p.evaluate(() => window.mailApi.outbox.list({}))
  assert.equal(sends.value.items.length, 1)
  assert.equal(sends.value.items[0].state, 'accepted')
})
test('2.4a 托盘继续提交，完全退出提示可取消，倒计时中崩溃恢复需复核', async (t) => {
  const c = await writeApp(t, '--inspect=0')
  await submit(c)
  const win = "process.mainModule.require('electron').BrowserWindow.getAllWindows()[0]"
  await main(c, win + '.close()')
  assert.equal(await main(c, win + '.isVisible()'), false)
  await c.page.getByText('请求已接受', { exact: true }).waitFor({ timeout: 15000 })
  await main(c, win + '.show()')
  await c.click('关闭')
  await submit(c, 30)
  await nativeDecision(c, 0)
  await main(c, "process.mainModule.require('electron').app.quit()")
  assert.match((await main(c, 'globalThis.lastQuestion')).message, /未完成/)
  await c.restart(true)
  await c.click('发件箱')
  await c.page.getByText('需复核', { exact: true }).waitFor()
  assert.equal(await c.page.getByText('请求已接受', { exact: true }).count(), 1)
})
test('2.4a 完全退出确认后重启，任务保留且不可自动领取', async (t) => {
  const c = await writeApp(t, '--inspect=0')
  await submit(c, 30)
  await nativeDecision(c, 1)
  const closed = c.page.waitForEvent('close', { timeout: 9000 })
  await main(c, "setTimeout(()=>process.mainModule.require('electron').app.quit(),300);true")
  await closed
  await c.restart()
  await c.click('发件箱')
  await c.page.getByText('需复核', { exact: true }).waitFor()
})
