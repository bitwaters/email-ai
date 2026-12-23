import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { suite } from './search-store.mjs'
import { embedding } from './embedding-store.mjs'
import { fixtures, quality } from './search-quality.mjs'
import { explore } from '../src/worker/search/explore.ts'
import { glossary } from '../src/worker/ai/terms.ts'
test('5.2e C05/06 冻结的跨语言题库，逐题核对原件和干扰项', async (t) => {
  const c = suite(t)
  c.grant()
  const ids = new Map(fixtures().corpus.map((r) => [c.mail(r.text).id, r.id]))
  const v = embedding(c)
  t.after(() => v.close())
  await v.build()
  const r = await quality(c, v, ids)
  if (process.env.RELAY_SEARCH_QUALITY)
    writeFileSync(process.env.RELAY_SEARCH_QUALITY, JSON.stringify(r, null, 2))
  assert.equal(r.records.length, 50)
  assert.ok(r.top5 >= 45, String(r.top5))
  for (const question of r.records.filter((q) => ['马赛港报价', '法国海关滞留'].includes(q.text)))
    assert.equal(question.top[0], question.expected[0])
})
test('5.2d 融合服从硬过滤，精确编号不调模型，纯本地不查模拟云，术语按账号', async (t) => {
  const c = suite(t)
  c.grant()
  const m = c.mail('Pressure relief valve MEP-B2-R03')
  const g = glossary(c.db)
  const p = g({
    accountId: 'gmail',
    action: 'preview',
    raw: JSON.stringify([{ word: '减压阀', value: 'Pressure relief valve', target: 'en' }])
  })
  g({ accountId: 'gmail', action: 'apply', planId: p.planId })
  const v = embedding(c)
  t.after(() => v.close())
  const service = explore(c.db, c.backend, v)
  const ask = async (text, q) => {
    const r = await service({ kind: 'search:more', input: c.request(text, q) })
    assert(r.ok)
    return r.value.items
  }
  assert.equal((await ask('减压阀'))[0].source.id, m.id)
  c.mail('DHL AWB held by French customs')
  await v.build({ model: 'embed' })
  const n = () => c.db.prepare('SELECT count(*) FROM ai_usage').pluck().get(),
    before = n()
  assert.equal((await ask('MEP-B2-R03', { localOnly: false }))[0].source.id, m.id)
  assert.deepEqual(await ask('法国海关滞留'), [])
  assert.equal(before, n())
  assert.deepEqual(await ask('from:nobody 法国海关滞留', { localOnly: false }), [])
  assert((await ask('法国海关滞留', { localOnly: false })).length)
})
