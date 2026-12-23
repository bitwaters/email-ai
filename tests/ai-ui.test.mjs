import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeApp } from './write-app.mjs'
import { main, nativeDecision } from './native-decision.mjs'
test('3A 预算检查、本机记忆增改、版本回退、加密导出与重启', async (t) => {
  const c = await writeApp(t, '--inspect=0')
  const { page: p, click } = c
  p.setDefaultTimeout(10000)
  await click('设置')
  await click('AI 与翻译')
  await click('运行模拟检查')
  await p.getByText('本机模拟通过，未使用邮箱内容').waitFor()
  await p.getByText(/1 次.*0.0006/).waitFor()
  await p.getByText('调整全局预算').click()
  await p.getByLabel('每天（元）').fill('3.5')
  await click('保存预算')
  await p.getByText('预算已保存').waitFor()
  await click('AI 记忆')
  const add = async (cat, text) => {
    await click('添加记忆')
    await p.getByLabel('记忆类别').selectOption(cat)
    await p.getByLabel('记忆内容').fill(text)
    await click('保存记忆')
    await p.getByText(text, { exact: true }).waitFor()
  }
  const first = 'RFI 统一译为技术澄清单'
  await add('term', first)
  await click('修改记忆')
  await p.getByLabel('记忆内容').fill('RFI 使用原文')
  await click('保存记忆')
  await p.getByText('RFI 使用原文').waitFor()
  await click('来源及版本')
  await nativeDecision(c)
  await click('回到此版')
  await p.getByText(first, { exact: true }).waitFor()
  await add('style', '法语邮件使用简洁、正式的语气')
  await add('identity', '称呼我为林工')
  await nativeDecision(c, 0)
  await click('确认')
  await p.getByText('已取消', { exact: true }).waitFor()
  assert.equal(await p.getByText('待确认', { exact: true }).count(), 1)
  await nativeDecision(c)
  await click('确认')
  await p.getByText('待确认', { exact: true }).waitFor({ state: 'detached' })
  if (process.env.RELAY_MEMORY_SCREENSHOT)
    await p.screenshot({ path: process.env.RELAY_MEMORY_SCREENSHOT })
  await p.getByText('使用范围与本次预览').click()
  await click('预览使用的记忆')
  await p.getByText('本次可用 3 条').waitFor()
  await p.getByLabel('本次禁读').check()
  await click('预览使用的记忆')
  await p.getByText('本次可用 0 条').waitFor()
  await p.getByLabel('临时模式').check()
  assert.ok(await p.getByRole('button', { name: '添加记忆' }).isDisabled())
  await p.getByLabel('临时模式').uncheck()
  await p.getByLabel('本次禁读').uncheck()
  await p.getByLabel('写作风格').click()
  await p.getByText('使用范围已更新').waitFor()
  assert.equal(await p.getByLabel('写作风格').isChecked(), false)
  await click('预览使用的记忆')
  await p.getByText('本次可用 2 条').waitFor()
  await p.getByText('使用范围与本次预览').click()
  const dir = await mkdtemp(join(tmpdir(), 'relay-memory-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const file = join(dir, 'test.relaymemory'),
    key = join(dir, 'test.relaykey')
  await main(
    c,
    `(()=>{const {dialog}=process.mainModule.require('electron');const paths=` +
      JSON.stringify([file, key]) +
      `;dialog.showSaveDialog=async()=>({filePath:paths.shift(),canceled:false});return true})()`
  )
  await p.getByText('加密导出与恢复').click()
  await nativeDecision(c)
  await click('加密导出')
  await p.getByText(/已导出 3 条/).waitFor()
  assert.equal((await readFile(key)).length, 32)
  assert.ok(!(await readFile(file)).includes(Buffer.from('林工')))
  const next = await c.restart()
  const r = await next.evaluate(async () => {
    const accountId = (await window.mailApi.accounts.list()).value[0].accountId
    const memory = await window.mailApi.memory.list({ accountId })
    const usage = await window.mailApi.ai.usage({ accountId, start: 0, end: Date.now() })
    const bad = await window.mailApi.memory.transfer({
      accountId,
      mode: 'export',
      file: '/tmp/not-allowed'
    })
    return [
      memory.value.items.length,
      memory.value.prefs.disabledMemory,
      usage.value.caps.day,
      usage.value.day,
      bad.error.code
    ]
  })
  assert.deepEqual(r, [3, ['style'], 3500000, 600, 'INPUT'])

  const second = await writeApp(t, '--inspect=0')
  const inspect = (page) =>
    page.evaluate(async () => {
      const accountId = (await window.mailApi.accounts.list()).value[0].accountId
      const memory = await window.mailApi.memory.list({ accountId })
      const usage = await window.mailApi.ai.usage({ accountId, start: 0, end: Date.now() })
      return [memory.value.items.length, usage.value.day]
    })
  assert.deepEqual(await inspect(second.page), [0, 0])
  await main(
    second,
    `(()=>{const {dialog}=process.mainModule.require('electron');const paths=` +
      JSON.stringify([file, key]) +
      `;dialog.showOpenDialog=async()=>({filePaths:[paths.shift()],canceled:false});return true})()`
  )
  await second.click('设置')
  await second.click('AI 记忆')
  await second.page.getByText('加密导出与恢复').click()
  await second.click('预览恢复')
  await second.page.getByText(/可恢复 3 条/).waitFor({ timeout: 10000 })
  assert.deepEqual(await inspect(second.page), [0, 0])
  await nativeDecision(second)
  await second.click('导入待确认')
  await second.page.getByText(/已恢复 3 条/).waitFor({ timeout: 10000 })
  const term = second.page.locator('.ai-note').filter({ hasText: first })
  await nativeDecision(second)
  await term.getByRole('button', { name: '确认', exact: true }).click()
  await term.getByText('已确认', { exact: true }).waitFor()
  await nativeDecision(second)
  await term.getByRole('button', { name: '删除记忆' }).click()
  await term.waitFor({ state: 'detached' })
  assert.deepEqual(await inspect(second.page), [2, 0])
  assert.deepEqual(await inspect(next), [3, 600])
})
