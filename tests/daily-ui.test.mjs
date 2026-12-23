import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeApp } from './write-app.mjs'
test('T2-13 本机恢复点入口，备份、核验和重开', async (t) => {
  const c = await writeApp(t),
    { click, page: p } = c
  await click('设置')
  await click('隐私与安全')
  await p.locator('summary').filter({ hasText: '本机恢复点' }).click()
  await click('立即备份')
  await p.getByText('已创建恢复点').waitFor()
  await click('验证恢复点')
  await p.getByText('文件与引用校验通过').waitFor()
  const next = await c.restart()
  const list = await next.evaluate(() => window.mailApi.storage.backups())
  assert.ok(list.ok && list.value.some((v) => v.verified))
})
