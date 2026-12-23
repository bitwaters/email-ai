import { suite } from './search-store.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conditions } from '../src/shared/conditions.ts'
test('5.1a/d C11 双向量值与精确版本、可编辑本地日期、保存条件保留账号边界', async (t) => {
  const { find, mail, call, db } = suite(t)
  const main = mail('B2 净高 2.40 m，MEP-B2-R03，设备 15 kW')
  const duplicate = mail('15kW')
  for (const text of ['1.5 kW', '-15 kW', '150 kW', 'MEP-B2-R3', 'MEP-B2-R04', '15 KW']) mail(text)
  for (const q of ['15kW', '15 kW']) {
    const items = (await find(q)).items
    assert.deepEqual(new Set(items.map((h) => h.source.id)), new Set([main.id, duplicate.id]))
    assert(items.every((h) => h.exact && h.snippet.includes(h.highlight)))
  }
  assert.equal((await find('MEP-B2-R03')).items[0].source.id, main.id)
  assert.equal(
    conditions('去年设计院发来的 PDF', new Date(2026, 0, 2)).suggestion,
    'from:设计院 after:2025-01-01 before:2026-01-01 filetype:pdf'
  )
  assert(conditions('最近设计院发来的 PDF').warning)
  const query = { text: 'is:unread from:wang', accountIds: ['gmail'], localOnly: true }
  const id = await call('save', { query, name: '待查' })
  assert.deepEqual(await call('saved', {}), [{ id, name: '待查', query }])
  db.exec("UPDATE accounts SET disconnected=1 WHERE id='gmail'")
  assert.deepEqual(await call('saved', {}), [])
  db.exec("UPDATE accounts SET disconnected=0 WHERE id='gmail'")
  assert(await call('forget', { id }))
})
test('5.1c 缓存译文按原件版本回查，策略撤销不能沿用', async (t) => {
  const { db, job, find, grant, engine } = suite(t)
  grant()
  const g = engine(async () => ({
    candidate: { kind: 'translation', pairs: [{ blockId: 'b1', translated: 'Check review R3' }] }
  }))
  await g.run({ ...job, task: 'translation', target: 'en' }).result
  assert.equal((await find('review')).items[0]?.field, '缓存译文')
  grant({ enabled: false })
  assert.equal((await find('review')).items.length, 0)
})
