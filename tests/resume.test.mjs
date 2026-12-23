import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './write-store.mjs'
import { queue, another, wire } from './outbox-store.mjs'
import { recoverQueue, wake, unfinished } from '../src/worker/writing/resume.ts'
import { list, view, advance, submit } from '../src/worker/writing/outbox.ts'
import { delivery } from '../src/worker/writing/delivery.ts'
test('2.4c、d 唤醒先核时长，第二台同账号没有设备一的队列', async (t) => {
  const a = fixture(t),
    b = fixture(t)
  const { item } = await queue(a)
  wake(a.db, 1000, 1901000)
  assert.equal(view(a.db, item).state, 'confirm')
  const before = await queue(a, another(a.d))
  wake(a.db, 1000, 2000)
  assert.equal(view(a.db, before.item).state, 'undo')
  await delivery(b.db, b.vault, () => true).tick()
  assert.deepEqual(list(b.db, 'gmail').items, [])
  assert.equal(b.db.prepare('SELECT count(*) FROM send_attempts').pluck().get(), 0)
  assert.equal(unfinished(a.db), 2)
  recoverQueue(a.db)
  assert.equal(view(a.db, before.item).state, 'confirm')
})
test('2.4b 提交中退出，重启后不能自动再次提交', async (t) => {
  const c = fixture(t),
    { db, vault } = c
  const { item } = await queue(c)
  const server = wire({ loseFinal: true })
  await advance(db, vault, item, true, 6000)
  db.exec(
    "CREATE TEMP TRIGGER crash BEFORE UPDATE ON send_attempts BEGIN SELECT RAISE(ABORT,'POWER'); END"
  )
  await assert.rejects(submit(db, vault, item, { transport: server.transport }), /POWER/)
  assert.equal(view(db, item).state, 'submitting')
  db.exec('DROP TRIGGER crash')
  recoverQueue(db)
  assert.equal(view(db, item).state, 'unknown')
  await submit(db, vault, item, { transport: server.transport })
  assert.equal(server.sink.messages.length, 1)
  assert.equal(db.prepare('SELECT phase FROM send_attempts').pluck().get(), 'interrupted')
})
