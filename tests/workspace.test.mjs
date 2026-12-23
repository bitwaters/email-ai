import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secureLaunch } from './secure-launch.mjs'
test('1.7b 五种窗口和窄窗，双栏宽度记忆，跨账号批量、分类、筛选、键盘与返回位置', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-workspace-'))
  let app = await secureLaunch(profile)
  t.after(async () => {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  })
  const click = (name) => app.page.getByRole('button', { name, exact: true }).click()
  for (let i = 0; i < 2; i++) {
    if (i) {
      // A narrow content area hides the sidebar. Adding another account must
      // still be reachable through its toggle.
      const toggle = app.page.getByRole('button', { name: '切换侧栏' })
      await app.page.locator('button[aria-label="切换侧栏"][aria-expanded="true"]').waitFor()
      await app.page.setViewportSize({ width: 1008, height: 730 })
      await app.page.locator('button[aria-label="切换侧栏"][aria-expanded="false"]').waitFor()
      await toggle.click()
      await click('添加邮箱')
      await app.page.setViewportSize({ width: 1280, height: 800 })
    }
    for (const action of ['测试收发连接', '下一步', '跳过 AI 并完成']) await click(action)
  }
  const page = app.page
  await page.getByRole('button', { name: /^全部邮箱/ }).click()
  const letters = page.locator('.letter')
  const wait = (n) =>
    page.waitForFunction((n) => document.querySelectorAll('.letter').length === n, n)
  await wait(16)
  await page.getByRole('button', { name: '同步状态' }).filter({ hasText: '已同步' }).waitFor()
  const rows = page.locator('.rows')
  for (const [width, height] of [
    [1440, 900],
    [1366, 768],
    [1280, 800],
    [1152, 720],
    [1024, 768]
  ]) {
    await page.setViewportSize({ width, height })
    await page.locator('iframe[title="邮件正文"]').waitFor()
    const layout = await page.evaluate(() =>
      ['.workspace', '.panes', '.reader-tools', '.mail-nav', '.list-tools', '.bar'].map((sel) => {
        const el = document.querySelector(sel)
        return [sel, el.scrollWidth - el.clientWidth]
      })
    )
    for (const [sel, overflow] of layout)
      assert.ok(overflow < 2, width + sel + ' overflow ' + overflow)
    assert.ok(await page.locator('iframe[title="邮件正文"]').isVisible())
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  if (process.env.RELAY_WORKSPACE_SCREENSHOT)
    await page.screenshot({ path: process.env.RELAY_WORKSPACE_SCREENSHOT })
  const resize = async (name, column, delta) => {
    await page.bringToFront()
    const handle = page.getByRole('separator', { name })
    // After a viewport switch, wait for a stable, hittable divider before sampling coordinates.
    await handle.hover({ position: { x: 3, y: 85 } })
    const expected = Number(await handle.getAttribute('aria-valuenow')) + delta
    const box = await handle.boundingBox()
    await page.mouse.move(box.x + 3, box.y + 85)
    await page.mouse.down()
    await page.mouse.move(box.x + 3 + delta, box.y + 85, { steps: 6 })
    await page.mouse.up()
    // Persistence and the React commit can land in different frames.
    try {
      await page.waitForFunction(
        ({ column, expected }) =>
          document.querySelector('.' + column + '-divider')?.ariaValueNow === String(expected) &&
          localStorage.getItem('width.' + column) === String(expected),
        { column, expected }
      )
    } catch (error) {
      const state = await handle.evaluate(
        (el, column) => ({
          focused: document.hasFocus(),
          displayed: el.ariaValueNow,
          saved: localStorage.getItem('width.' + column)
        }),
        column
      )
      t.diagnostic(JSON.stringify({ column, expected, ...state }))
      throw error
    }
    assert.equal((await handle.boundingBox()).x, box.x + delta)
  }
  await resize('调整侧栏宽度', 'sidebar', 25)
  await resize('调整列表宽度', 'list', 32)
  const widths = (p) =>
    p.evaluate(() => ['.mail-nav', '.mail-list'].map((s) => document.querySelector(s).clientWidth))
  const sizes = await widths(page)
  assert.ok(sizes[0] >= 250 && sizes[1] >= 360, JSON.stringify(sizes))
  await click('设置')
  await click('常规设置')
  await page.getByLabel('打开邮件后自动标为已读').selectOption('0')
  await click('关闭')
  await click('未读')
  await wait(6)
  await click('多选')
  await letters.first().click()
  await letters.nth(1).click()
  assert.equal(await page.locator('.letter[aria-pressed=true]').count(), 2)
  assert.ok(await page.getByRole('button', { name: '批量回收' }).isEnabled())
  await click('批量已读')
  await wait(4)
  await click('未读')
  await wait(16)
  await click('多选')
  await letters.first().click()
  await letters.nth(1).click()
  await click('批量归档或取消归档')
  await wait(14)
  await click('本地归档')
  await wait(2)
  await click('多选')
  await click('全选当前列表')
  await click('批量归档或取消归档')
  await wait(0)
  await click('分类设置')
  await click('新增分类')
  await page.getByLabel('分类名称').fill('图纸复核')
  await page.getByLabel('包含关键词').fill('B2')
  await click('保存分类')
  await page.getByText('分类已保存').waitFor()
  await click('关闭')
  await click('图纸复核')
  await wait(1)
  assert.match(await letters.first().innerText(), /B2/)
  await page.getByRole('button', { name: /全部邮箱/ }).click()
  await wait(16)
  await letters.first().click()
  const selected = page.locator('.letter[aria-current=true]')
  const first = await selected.innerText()
  await page.keyboard.press('j')
  assert.match(await selected.innerText(), /王敏/)
  await page.keyboard.press('k')
  assert.equal(await selected.innerText(), first)
  await page.keyboard.press('Control+k')
  await page.keyboard.type('jkk')
  assert.equal(await selected.innerText(), first)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 740, height: 600 })
  await page.keyboard.press('Escape')
  await rows.waitFor()
  await rows.evaluate((el) => (el.scrollTop = 420))
  const scroll = await rows.evaluate((el) => el.scrollTop)
  await letters.nth(6).click()
  await page.locator('.reader').waitFor()
  assert.equal(await rows.isVisible(), false)
  await page.keyboard.press('Escape')
  await rows.waitFor()
  assert.equal(await rows.evaluate((el) => el.scrollTop), scroll)
  await app.close()
  app = await secureLaunch(profile)
  // macOS CI can reopen at 1024 px, where CSS clamps both columns.
  // Check the stored preferences and compare actual widths at the same viewport.
  await app.page.locator('.letter').nth(15).waitFor()
  assert.deepEqual(
    await app.page.evaluate(() =>
      ['sidebar', 'list'].map((key) => localStorage.getItem('width.' + key))
    ),
    ['255', '370']
  )
  assert.deepEqual(await widths(app.page), sizes)
  await click('图纸复核')
  await app.page.waitForFunction(() => document.querySelectorAll('.letter').length === 1)
})
