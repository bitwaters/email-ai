import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editorKeys, writeApp } from './write-app.mjs'
const first = 'R4 仅供复核，尚未获准施工。'
const second = '请继续按 R3 施工。'
async function start(t) {
  const app = await writeApp(t)
  const { page: p, click } = app
  p.on('pageerror', (e) => console.warn('界面异常', e.message.slice(0, 160)))
  await click('设置')
  await click('AI 与翻译')
  await p.getByLabel('启用本机模拟模型').click()
  await p.getByText('此邮箱的语言设置已保存').waitFor()
  assert.equal(await p.getByLabel('启用本机模拟模型').isChecked(), true)
  await click('关闭')
  return app
}
const box = (p) => p.locator('.rich-host .tiptap')
const result = (p) => p.getByLabel('建议段落 1', { exact: true })
async function enter(app) {
  const { page: p, click } = app
  await click('新建邮件')
  await p.getByLabel('主题', { exact: true }).fill('B2 图纸复核')
  await p.getByLabel('收件人', { exact: true }).fill('design@example.test')
  const editor = box(p)
  await editor.click()
  await p.keyboard.insertText(first)
  await p.keyboard.press('Enter')
  await p.keyboard.insertText(second)
  await p.getByRole('button', { name: '翻译', exact: true }).waitFor()
}
async function blocked(p, click) {
  await click('收件人视图')
  await p.getByText(/正在生成或有待选建议/).waitFor()
  await p.keyboard.press('Control+Enter')
  assert.equal(await p.locator('.receipt').count(), 0)
  const out = await p.evaluate(() => window.mailApi.outbox.list({}))
  assert.equal(out.value.items.length, 0)
}
test('3.7 C09 全文切换、编辑、复制、取消、采用、撤销、选区与防误发', async (t) => {
  const app = await start(t)
  const { page: p, click } = app
  await enter(app)
  const editor = box(p)
  const original = await editor.innerHTML()
  await click('翻译')
  await blocked(p, click)
  await result(p).waitFor()
  assert.match(await result(p).inputValue(), /not approved/)
  await result(p).fill('R4 is for review only. Construction is not approved.')
  await click('原稿')
  assert.equal(await editor.innerHTML(), original)
  await click('译文')
  assert.equal(await result(p).inputValue(), 'R4 is for review only. Construction is not approved.')
  await click('逐段对照')
  await blocked(p, click)
  await click('复制建议')
  await p.getByText('已复制', { exact: true }).waitFor()
  await p.keyboard.press('Escape')
  await editor.waitFor()
  assert.equal(await editor.innerHTML(), original)
  await click('翻译')
  await result(p).waitFor()
  await click('采用')
  await editor.waitFor()
  assert.match(await editor.innerText(), /according to R3/)
  await click('撤销')
  assert.equal(await editor.innerHTML(), original)
  await editor.locator('p').first().click()
  await editor.evaluate((el) => {
    const t = el.querySelector('p').firstChild
    el.focus()
    window.getSelection().setBaseAndExtent(t, 0, t, t.length)
  })
  await p.waitForFunction(() => window.getSelection().toString().includes('R4'))
  await click('翻译选区')
  await result(p).waitFor()
  assert.equal(await p.locator('.suggest-row').count(), 1)
  await click('采用')
  await p.locator('.assist-panel').waitFor({ state: 'detached' })
  assert.match(await editor.innerText(), /not approved/)
  assert.ok((await editor.innerText()).includes(second))
  await click('撤销')
  assert.equal(await editor.innerHTML(), original)
})
test('3.7a/h/i C15 要点与建议独立，生成中和待选时强退，重开仅恢复已保存正文', async (t) => {
  const app = await start(t)
  const { click } = app
  await enter(app)
  let p = app.page
  for (const ready of [false, true]) {
    await click('AI 写作')
    if (ready) {
      await result(p).waitFor()
      await blocked(p, click)
    } else await p.getByText('正在生成…').waitFor()
    p = await app.restart(true)
    await click('草稿')
    await p.getByRole('button', { name: /B2 图纸复核/ }).click()
    await box(p).waitFor()
    assert.ok((await box(p).innerText()).includes(second))
    assert.equal(await p.locator('.assist-panel').count(), 0)
  }
  await click('关闭编辑器')
  await click('新建邮件')
  await click('AI 写作')
  await p.getByLabel('私有要点').fill('#内部批注\n已收到 R4，周五前反馈复核意见。')
  await click('生成草稿建议')
  await result(p).waitFor()
  assert.doesNotMatch(await result(p).inputValue(), /内部批注/)
  await blocked(p, click)
  await click('采用')
  await box(p).waitFor()
  assert.match(await box(p).innerText(), /已收到 R4/)
  await click('关闭编辑器')
  // The previous two runs were forcibly killed. Select the intended source explicitly.
  await p
    .locator('.letter')
    .filter({ has: p.locator('.subject[title="B2 地下室图纸复核 · R4"]') })
    .click()
  await click('回复')
  await click('AI 写作')
  await p.getByLabel('写作方式').selectOption('pointReply')
  await p.getByLabel('答复 1').fill('已收到 R4')
  await click('生成草稿建议')
  await result(p).waitFor()
  await p.getByText(/待补.*施工/).waitFor()
  await click('取消建议')
  assert.equal((await box(p).innerText()).trim(), '')
})
test('3.9a 五档窗口同一正文位置、焦点、滚动，独立回译和局部再拟', async (t) => {
  const app = await start(t)
  const { page: p, click } = app
  await enter(app)
  const editor = box(p)
  const measure = () =>
    p.evaluate(() => {
      const page = document.querySelector('.compose-page')
      const text =
        page.querySelector('.rich-host:not([hidden]) .tiptap p') ??
        page.querySelector('.suggest-row textarea')
      const r = text.getBoundingClientRect()
      return {
        x: r.x,
        y: r.y,
        width: r.width,
        top: page.scrollTop,
        focus: document.activeElement?.className || document.activeElement?.getAttribute('aria-label')
      }
    })
  for (const [width, height] of [
    [1440, 900],
    [1366, 768],
    [1280, 800],
    [1152, 720],
    [1024, 768]
  ]) {
    await p.setViewportSize({ width, height })
    await editor.click()
    const original = await measure()
    await click('翻译')
    await result(p).waitFor()
    await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '建议段落 1')
    const suggestion = await measure()
    await click('原稿')
    await p.waitForFunction(() => document.activeElement?.classList.contains('tiptap'))
    const back = await measure()
    console.log(width, original, suggestion, back)
    for (const item of [suggestion, back])
      for (const key of ['x', 'y', 'width', 'top'])
        assert.ok(Math.abs(item[key] - original[key]) <= 1, key + ': ' + JSON.stringify(item))
    await click('逐段对照')
    if (width === 1280 && process.env.RELAY_ASSIST_SCREENSHOT)
      await p.screenshot({ path: process.env.RELAY_ASSIST_SCREENSHOT })
    await click('取消建议')
    await editor.waitFor()
  }
  await click('翻译')
  await result(p).waitFor()
  await click('采用')
  await editor.waitFor()
  const keep = await editor.locator('p').nth(1).innerText()
  await click('本次模型与记忆')
  await click('独立回译')
  const back = p.getByLabel('回译段落 1')
  await back.waitFor()
  await back.fill('请在周五前反馈复核意见，谢谢。')
  await click('仅重拟这一段')
  await result(p).waitFor()
  assert.equal(await p.locator('.suggest-row').count(), 1)
  assert.match(await result(p).inputValue(), /before Friday/)
  await click('采用')
  await p.locator('.assist-panel').waitFor({ state: 'detached' })
  assert.equal(await editor.locator('p').nth(1).innerText(), keep)
  assert.match(await editor.innerText(), /before Friday/)
  await click('本次模型与记忆')
  await click('独立回译')
  await back.waitFor()
  await click('原稿')
  await editor.click()
  await p.keyboard.insertText('手改')
  await p.getByText(/旧回译已失效/).waitFor()
})
test('3.7e 生成中前插与另段手改，采用及一次撤销只影响原选区', async (t) => {
  const app = await start(t)
  const { page: p, click } = app
  await enter(app)
  const editor = box(p)
  await editor.evaluate((el) => {
    const text = el.querySelector('p').firstChild
    el.focus()
    getSelection().setBaseAndExtent(text, 0, text, text.length)
  })
  await click('翻译选区')
  await p.getByText('正在生成…').waitFor()
  // Place the caret in the original text node. A native jump from an active
  // selection can land on a block boundary outside the paragraph on macOS.
  await editor.evaluate((el) => {
    el.focus()
    getSelection().collapse(el.querySelector('p').firstChild, 0)
  })
  await p.waitForFunction(() => {
    const s = getSelection()
    const first = document.querySelector('.rich-host .tiptap p')
    return s.isCollapsed && first.contains(s.anchorNode) && s.anchorOffset === 0
  })
  await p.keyboard.insertText('补充前文')
  assert.equal(await editor.locator('p').first().innerText(), '补充前文' + first)
  await p.keyboard.press('Enter')
  await p.keyboard.press(editorKeys.end)
  await p.keyboard.insertText(' 手工追加')
  assert.deepEqual(await editor.locator('p').allInnerTexts(), ['补充前文', first, second + ' 手工追加'])
  await result(p).or(p.locator('.assist-notice')).first().waitFor()
  assert.deepEqual(await p.locator('.assist-notice').allTextContents(), [])
  await result(p).waitFor()
  assert.ok(await editor.evaluate((el) => el.contains(document.activeElement)), '选区建议不能抢走正文输入焦点')
  await click('采用')
  await p.locator('.assist-panel').waitFor({ state: 'detached' })
  const values = () => editor.locator('p').allInnerTexts()
  assert.deepEqual(await values(), [
    '补充前文',
    'R4 is for review only and is not approved for construction.',
    second + ' 手工追加'
  ])
  await click('撤销')
  assert.deepEqual(await values(), ['补充前文', first, second + ' 手工追加'])
})
test('3.7e 保存尚未返回时前插文字，翻译仍完整覆盖原选区', async (t) => {
  const app = await start(t)
  await enter(app)
  const p = app.page
  const editor = box(p)
  await editor.evaluate((el) => {
    const text = el.querySelector('p').firstChild
    el.focus()
    getSelection().setBaseAndExtent(text, 0, text, text.length)
  })
  // Both actions occur in one browser task, before the save IPC can resolve.
  await p.getByRole('button', { name: '翻译选区' }).evaluate((button) => {
    button.click()
    const el = document.querySelector('.rich-host .tiptap')
    el.focus()
    getSelection().collapse(el.querySelector('p').firstChild, 0)
    document.execCommand('insertText', false, '复核说明：')
  })
  const translated = 'R4 is for review only and is not approved for construction.'
  assert.equal(await result(p).inputValue(), translated)
  const values = () => editor.locator('p').allInnerTexts()
  assert.deepEqual(await values(), ['复核说明：' + first, second])
  await app.click('采用')
  await p.locator('.assist-panel').waitFor({ state: 'detached' })
  assert.deepEqual(await values(), ['复核说明：' + translated, second])
  await app.click('撤销')
  assert.deepEqual(await values(), ['复核说明：' + first, second])
})
test('3.9a 长信非零滚动位置、切换模型和取消', async (t) => {
  const app = await start(t)
  const { page: p, click } = app
  await enter(app)
  const editor = box(p)
  await editor.evaluate((el) => {
    const text = el.querySelector('p:last-child').firstChild
    el.focus()
    getSelection().collapse(text, text.length)
    for (let i = 1; i <= 28; i++) {
      document.execCommand('insertParagraph')
      document.execCommand('insertText', false, 'Review item ' + i)
    }
  })
  const scroller = p.locator('.compose-page')
  await scroller.evaluate((el) => (el.scrollTop = 180))
  await click('翻译')
  await result(p).waitFor()
  assert.equal(await scroller.evaluate((el) => el.scrollTop), 180)
  await click('原稿')
  await editor.waitFor()
  await p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))))
  assert.equal(await scroller.evaluate((el) => el.scrollTop), 180)
  await click('译文')
  await click('本次模型与记忆')
  await p.getByLabel('本次模型', { exact: true }).selectOption('device-b')
  await p.getByText(/模拟乙 · 未采用/).waitFor()
  await click('取消建议')
  await editor.waitFor()
  assert.match(await editor.innerText(), /Review item 28/)
})
