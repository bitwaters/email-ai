import { test } from 'node:test'
import assert from 'node:assert/strict'
import { suite } from './search-store.mjs'
import { embedding } from './embedding-store.mjs'
import { change, records } from '../src/worker/ai/memory.ts'
import { simulate } from '../src/worker/search/embedding.ts'
import { setImmediate } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
test('5.2a–d 估算绑定授权，暂停取消断点续建，换空间不串查、不改记忆或自动计费', async (t) => {
  const c = suite(t)
  const { db, mail, grant } = c
  grant({ providers: ['device', 'device-b', 'embed'] })
  change(db, {
    accountId: 'gmail',
    action: 'save',
    item: { category: 'term', scope: 'account', text: 'RFI 统一为技术澄清单', localOnly: true, name: '' }
  })
  const prior = records(db, 'gmail')
  const hit = mail('Port unloading delayed by strike')
  mail('Port unloading delayed by strike\n> quoted message')
  for (let i = 0; i < 14; i++) mail('Dispatch letter ' + i)
  const v = embedding(c)
  assert.equal(v.use('status').phase, 'off')
  const plan = await v.quote()
  assert.equal(plan.unique, 16)
  assert.throws(() => v.use('start', plan, false), /POLICY/)
  v.use('start', plan)
  await setImmediate()
  const stop = v.use('pause')
  assert(stop.done > 0 && stop.done < stop.total)
  await setImmediate()
  assert.equal(v.use('status').done, stop.done)
  v.use('resume')
  await setImmediate()
  v.use('cancel')
  assert.equal(v.use('status').phase, 'cancelled')
  v.close()
  const w = embedding(c)
  t.after(() => w.close())
  const next = await w.quote()
  assert(next.remaining > 0 && next.remaining < next.unique)
  await w.build()
  assert.equal((await w.quote()).remaining, 0)
  assert(w.nearest('gmail', '码头卸货延迟', true).some((h) => h.message_id === hit.id))
  assert(
    !readFileSync(join(w.path('gmail', 'device'), 'vector.db')).includes(Buffer.from('SQLite format'))
  )
  const b = await w.quote({ model: 'device-b', mode: 'custom', after: c.now })
  assert.equal(b.dimensions, 384)
  w.use('start', b)
  await w.finish()
  assert.deepEqual(w.nearest('gmail', '码头卸货延迟', true), [])
  const cloud = await w.quote({ model: 'embed' })
  assert.equal(db.prepare("SELECT count(*) FROM ai_usage WHERE provider='simulated'").pluck().get(), 0)
  w.use('start', cloud)
  const status = await w.finish()
  assert(status.micro > 0 && status.micro <= cloud.micro)
  assert.deepEqual(w.nearest('gmail', '码头卸货延迟', true), [])
  assert(w.nearest('gmail', '码头卸货延迟', false).length)
  assert.deepEqual(records(db, 'gmail'), prior)
  const stale = await w.quote()
  grant({ vector: false })
  assert.throws(() => w.use('start', stale), /POLICY/)
  assert.deepEqual(w.nearest('gmail', '码头卸货延迟', false), [])
})
test('5.2d 模型故障不影响本地原文', async (t) => {
  const c = suite(t)
  c.grant()
  let offline = false
  const v = embedding(c, (id, text) => {
    if (offline) throw Error('UNAVAILABLE')
    return simulate(id, text)
  })
  t.after(() => v.close())
  await v.build()
  offline = true
  assert.throws(() => v.nearest('gmail', '复核', true))
  assert.equal((await c.find('R3')).items[0].source.id, c.msg.id)
})
