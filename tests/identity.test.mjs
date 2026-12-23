import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailStore, sample, where } from './mail-store.mjs'
import { identityStore, MailConflict } from '../src/worker/mail/identity.ts'

test('C19 账号、标签、同名主题、冲突头和不确定的候选互相隔离', (t) => {
  const { db } = mailStore(t)
  const { store } = identityStore(db)
  const thread = (id) => db.prepare('SELECT thread_id FROM messages WHERE id=?').pluck().get(id)
  const first = store(where('163', 1), sample)
  assert.equal(first, store(where('163', 1), sample))
  assert.equal(first, store(where('163', 3, 'project'), sample))
  const another = store(where('163', 2), { ...sample, text: '独立事项' })
  assert.notEqual(first, another)
  assert.notEqual(thread(first), thread(another))
  assert.throws(() => store(where('163', 1), { ...sample, text: '破坏原信' }), MailConflict)
  for (const messageIds of [[], ['<a@b>', '<b@c>']]) {
    const input = { ...sample, messageIds }
    assert.notEqual(
      store(where('163', messageIds.length + 4), input),
      store(where('163', messageIds.length + 4, 'project'), input)
    )
  }
  const gmail = {
    ...sample,
    gmailId: '18446744073709551500',
    parts: [{ partId: '1', filename: '清单.pdf', mime: 'application/pdf', size: 75 }]
  }
  const id = store(where('gmail', 1), gmail)
  assert.notEqual(id, first)
  assert.equal(id, store(where('gmail', 77, 'project'), gmail))
  assert.equal(db.prepare('SELECT count(*) FROM attachments WHERE message_id=?').pluck().get(id), 1)
  assert.equal(db.prepare('SELECT count(*) FROM index_changes WHERE object_key=?').pluck().get(id), 1)
  assert.equal(
    db.prepare('SELECT count(*) FROM message_locations WHERE message_id=?').pluck().get(id),
    2
  )
  assert.throws(() => store(where('163', 9), gmail), MailConflict)
  assert.throws(() => store(where('gmail', 0), gmail), MailConflict)
  assert.throws(() => store(where('gmail', 1, 'not-owned'), gmail), /POLICY/)
  assert.notEqual(store(where('163', 1, 'inbox', '2'), { ...sample, text: '新世代' }), first)
  const graph = { ...sample, immutableId: 'opaque-A' }
  assert.equal(
    store(where('graph', 'opaque-A'), graph),
    store(where('graph', 'opaque-A', 'sent'), graph)
  )
  assert.deepEqual(db.pragma('foreign_key_check'), [])
})

test('会话优先引用链，主题回退同时要求参与人、时间窗与唯一候选', (t) => {
  const { db } = mailStore(t)
  const { store } = identityStore(db)
  const thread = (uid, patch) =>
    db
      .prepare('SELECT thread_id FROM messages WHERE id=?')
      .pluck()
      .get(store(where('163', uid), { ...sample, messageIds: [], ...patch }))
  const id = thread(1, sample)
  assert.equal(thread(2, { subject: '更新内容', references: sample.messageIds }), id)
  assert.equal(thread(3, { subject: 'Re: 材料验收' }), id)
  assert.notEqual(thread(4, { subject: '回复：材料验收', from: 'other@example.test' }), id)
  assert.notEqual(thread(5, { subject: '回复：材料验收', receivedAt: 32 * 86400000 }), id)
  assert.notEqual(thread(6, { subject: '材料验收' }), id)
  assert.notEqual(thread(7, { subject: 'Re: 材料验收' }), id)
})
