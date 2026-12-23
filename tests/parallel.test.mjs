import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aiStore } from './ai-store.mjs'
import { glossary } from '../src/worker/ai/terms.ts'
import { reader } from '../src/worker/ai/reader.ts'
import { simulate } from '../src/worker/ai/simulated.ts'
import { parallel } from '../src/shared/parallel.ts'
import { sanitize } from '../src/worker/reading/sanitize.ts'
test('3.6a–c 分段语言、表格、链接、方向，缓存、手动和停用', async (t) => {
  const { db, mail, grant, now } = aiStore(t)
  const body = 'Bonjour,\n林工，请核对。\nPlease confirm receipt.\nمرحبا\nMEP-B2-R03\nInvoice number'
  const ref = { ...mail(body), accountId: 'gmail' }
  let n = 0
  const rr = reader(
    db,
    async (id, input) => {
      n++
      return { candidate: simulate(id, input), usage: { input: 20, output: 20 } }
    },
    () => now
  )
  await assert.rejects(rr.read(ref))
  assert.equal(n, 0)
  grant({ automatic: true })
  const lines = await rr.read(ref)
  assert.deepEqual(
    lines.slice(0, 4).map((l) => l.lang),
    ['fr', 'zh-CN', 'en', 'ar']
  )
  assert.equal(lines[2].translated, '请确认收货。')
  assert.equal(lines[1].translated, lines[1].original)
  assert.deepEqual(lines, await rr.read(ref))
  assert.equal(n, 1)
  const original = sanitize(
    { accountId: 'gmail', id: ref.id, blocks: [], warnings: [] },
    '<table><tr><td>Invoice number</td><td>MEP-B2-R03</td></tr></table><p dir="rtl">مرحبا</p><a href="https://example.test/abc">link</a><p>Please confirm receipt.</p>',
    []
  )
  for (const mode of ['both', 'translation', 'side']) {
    const html = parallel(original.html, lines, mode)
    assert.match(html, /发票编号/)
    assert.match(html, /MEP-B2-R03/)
    assert.match(html, /dir="rtl"/)
    assert.match(html, /<table>/)
    assert.match(html, /link \[1\]/)
    assert.equal(original.links[0].url, 'https://example.test/abc')
    assert.equal(html.includes('Please confirm receipt.'), mode !== 'translation')
  }
  assert.doesNotMatch(
    parallel(original.html, [{ ...lines[2], translated: '<img src="x">' }], 'both'),
    /<img/
  )
  grant({ automatic: true, autoTranslate: false })
  await assert.rejects(rr.read(ref))
  await rr.read(ref, true)
  assert.equal(n, 2)
  grant({ translation: false })
  await assert.rejects(rr.read(ref, true))
  assert.equal(n, 2)
})
test('3.8a 阅读遇到同级术语冲突不调用，手动选择仅对本次有效', async (t) => {
  const { db, mail, grant, now } = aiStore(t)
  const accountId = 'gmail',
    ref = { ...mail('Please check RFI.'), accountId }
  grant({ automatic: true })
  const g = glossary(db)
  const plan = g({
    accountId,
    action: 'preview',
    raw: JSON.stringify(
      ['技术问询', '技术澄清单'].map((value) => ({ value, word: 'RFI', target: 'zh-CN' }))
    )
  })
  const choices = g({ accountId, action: 'apply', planId: plan.planId }).items
  let n = 0
  const r = reader(
    db,
    async (id, input) => {
      n++
      return { candidate: simulate(id, input) }
    },
    () => now
  )
  await assert.rejects(r.read(ref), /CONFLICT/)
  assert.equal(n, 0)
  const choice = choices.find((t) => t.value === '技术澄清单')
  assert.match(
    (await r.read(ref, true, 'zh-CN', crypto.randomUUID(), choice.id))[0].translated,
    /技术澄清单/
  )
  await assert.rejects(r.read(ref), /CONFLICT/)
  assert.equal(n, 1)
})
