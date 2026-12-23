import { test } from 'node:test'
import assert from 'node:assert/strict'
import { suite } from './search-store.mjs'
import { range } from '../src/shared/search.ts'
import { plan } from '../src/worker/search/scope.ts'
test('5.2a/b 关闭与四种建库范围，授权后默认平衡和附件按需，预算估算零调用', async (t) => {
  const { db, vault, grant, mail, now } = suite(t)
  const quote = async (opts) =>
    (await plan(db, vault, range.parse({ accountId: 'gmail', ...opts }), () => false)).quote
  assert.equal((await quote({ mode: 'off' })).blocks, 0)
  await assert.rejects(quote({}), /POLICY/)
  grant()
  mail('验收'.repeat(1200), 24)
  mail('请复核 R3')
  const a = await quote({ mode: 'economy' }),
    b = await quote({}),
    c = await quote({ mode: 'full' }),
    d = await quote({ mode: 'custom', after: now - 2 * 86400000 })
  assert(a.unique < b.unique && b.unique < c.unique)
  assert.equal(d.messages, 2)
  assert.equal(d.unique, 1)
  const cloud = await quote({ model: 'embed' })
  assert(cloud.micro >= cloud.tokens * cloud.price && cloud.micro > 0)
  assert.equal(c.bytes, c.unique * c.dimensions * 4)
  assert.equal(db.prepare('SELECT count(*) FROM ai_usage').pluck().get(), 0)
  await assert.rejects(quote({ mode: 'custom' }), /INPUT/)
})
