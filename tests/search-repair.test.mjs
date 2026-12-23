import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './search-store.mjs'
import { embedding } from './embedding-store.mjs'
test('5.4c/d 损坏单个向量空间，显式清除重估后独立重建，断开仅可查本机原文，移除可重入', async (t) => {
  const c = suite(t)
  c.grant()
  c.mail('Cold chain temperature excursion')
  const ref = await c.find('Cold')
  const v = embedding(c)
  await v.build()
  const path = v.path('gmail', 'device')
  v.close()
  writeFileSync(join(path, 'vector.db'), Buffer.alloc(8192))
  const w = embedding(c)
  t.after(() => w.close())
  assert.equal((await w.quote()).damaged, true)
  assert.deepEqual((await c.find('Cold')).items, ref.items)
  assert.throws(() => w.use('clear', { model: 'device' }, false), /POLICY/)
  w.use('clear', { model: 'device' })
  await w.build()
  assert(w.nearest('gmail', '冷链超温', true).length)
  c.db.exec("UPDATE accounts SET disconnected=1 WHERE id='gmail'")
  assert.equal(w.nearest('gmail', '冷链超温', true).length, 0)
  assert.equal((await c.find('Cold')).items.length, 1)
  w.purge('gmail')
  w.purge('gmail')
  assert.equal(existsSync(path), false)
  assert.equal(c.db.pragma('integrity_check', { simple: true }), 'ok')
})

import { fixture } from './write-store.mjs'
import { localSearch } from '../src/worker/storage/local-search.ts'
import { schema } from './search-store.mjs'
import { queue, deliver, another, wire } from './outbox-store.mjs'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { tasks } from './task-store.mjs'
import { setImmediate } from 'node:timers/promises'
test('5.4b 全文重建中可入库、修改草稿和完成一次模拟投递，增量不丢', async (t) => {
  const c = fixture(t)
  const { put } = tasks(t, c)
  const { item } = await queue(c)
  const draft = another(c.d)
  const server = wire()
  c.db.transaction(() => {
    for (let i = 0; i < 1200; i++) put('进度 ' + i)
  })()
  const search = localSearch(c.db, { ...c.vault, key: Buffer.from(c.vault.key) }, schema, () => false)
  t.after(() => search.close())
  let done = false
  const work = search
    .dispatch({
      kind: 'search:index',
      input: { accountIds: ['gmail', '163', 'graph'], action: 'rebuildText' }
    })
    .then((r) => {
      done = true
      return r
    })
  await setImmediate()
  assert.equal(done, false)
  const received = put('追加记录 XR-505')
  const saved = saveDraft(c.db, draft)
  assert.equal(loadDraft(c.db, saved).envelope.subject, draft.envelope.subject)
  assert.equal((await deliver(c, item, server)).state, 'accepted')
  assert.equal(server.sink.messages.length, 1)
  assert((await work).ok)
  const result = await search.dispatch({
    kind: 'search:query',
    input: { text: 'XR-505', queryId: crypto.randomUUID(), localOnly: true, accountIds: ['gmail'] }
  })
  assert.equal(result.value.items[0].source.id, received.id)
})
