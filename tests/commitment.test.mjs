import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './write-store.mjs'
import { tasks, invoice, base, day } from './task-store.mjs'
import { queue, wire, deliver } from './outbox-store.mjs'
import { rebuild } from '../src/worker/tasks/project.ts'
import { row, frozen, cancel } from '../src/worker/writing/outbox.ts'
import { reconcile, evidence } from '../src/worker/writing/sent.ts'
import { hash } from '../src/worker/writing/check.ts'
const a = 'wang@example.test',
  b = 'bo@example.test'
function prepare(t, provider = 'gmail') {
  const c = fixture(t),
    { db, d } = c
  tasks(t, c)
  d.accountId = provider
  d.envelope.identityId = provider + '@example.test'
  d.editor.doc.content[0].content[0].text = '我会明天发送报价。'
  const all = () => rebuild(db, provider)
  return { c, db, d, all }
}
function verify(db, item, address, result = 'accepted') {
  const r = row(db, item),
    p = frozen(r).content
  evidence(db, item, {
    messageId: r.message_id_header,
    from: p.envelope.identityId,
    hash: hash(p),
    address,
    at: 8000,
    result
  })
}
test('4.2a–d 草稿、撤销、失败与未知均无承诺，混合接受按证据去重，退信按对象恢复', async (t) => {
  for (const state of ['cancel', 'reject', 'unknown', 'partial', 'accepted']) {
    const { c, db, d, all } = prepare(t)
    d.envelope.cc = [{ address: b }]
    assert.deepEqual(all(), [])
    const { item } = await queue(c)
    assert.deepEqual(all(), [])
    if (state === 'cancel') cancel(db, item, () => 2000)
    else
      await deliver(
        c,
        item,
        wire({
          reject: state === 'partial' ? [b] : state === 'reject' ? [a, b] : [],
          loseFinal: state === 'unknown'
        })
      )
    const count = state === 'partial' ? 1 : state === 'accepted' ? 2 : 0
    assert.equal(all().length, count, state)
    reconcileIfAccepted()
    function reconcileIfAccepted() {
      if (!count) return
      reconcile(db, item, { providerSaved: true })
      const prev = all()
      assert.equal(prev.length, count)
      assert.ok(prev.every((v) => v.commitment && v.status === 'pending'))
      assert.deepEqual(all(), prev)
      verify(db, item, a, 'bounced')
      const next = all()
      assert.equal(next.filter((v) => v.commitment).length, count - 1)
      assert.equal(next.find((v) => v.person === a).needsReview, true)
      if (count === 2)
        assert.deepEqual(
          next.find((v) => v.person === b),
          prev.find((v) => v.person === b)
        )
    }
  }
})
test('4.2d、4.4b Graph 202 后逐人补证，重复无副作用，退信只影响该人', async (t) => {
  const { c, d, db, all } = prepare(t, 'graph')
  d.envelope.cc = [{ address: b }]
  const { item } = await queue(c, d, { followupAt: 7000 })
  await deliver(c, item, { transport: async () => ({ channel: 'graph', code: 202, states: new Map() }) })
  assert.deepEqual(all(), [])
  verify(db, item, a)
  assert.equal(all().filter((x) => x.status === 'waiting').length, 1)
  const one = all().filter((x) => x.commitment)
  assert.equal(one.length, 1)
  assert.equal(one[0].person, a)
  assert.throws(() => verify(db, item, a))
  assert.deepEqual(
    all().filter((x) => x.commitment),
    one
  )
  verify(db, item, b)
  assert.equal(all().filter((x) => x.commitment).length, 2)
  assert.equal(all().filter((x) => x.status === 'waiting').length, 2)
  verify(db, item, b, 'bounced')
  assert.equal(all().filter((x) => x.status === 'waiting').length, 1)
  assert.deepEqual(
    all().filter((x) => x.commitment),
    one
  )
})
test('4.2b C01–03、C10 已发手机回复保留原期限与承诺时间，冒名发件不计', async (t) => {
  const { db, receive, sent } = tasks(t)
  await receive(invoice)
  sent('明天发修正版，200 箱仍按下周三发出')
  sent('我会私下付款', 'client@example.test', { from: 'stranger@example.test' })
  const all = () => rebuild(db, 'gmail')
  const commitments = all().filter((i) => i.commitment)
  assert.equal(commitments.length, 1)
  const v = commitments[0]
  assert.equal(v.timeDetails.due.original, 'avant ce vendredi')
  assert.equal(v.timeDetails.promised.original, '明天')
  assert.equal(v.timeDetails.promised.localDate, '2026-12-22')
  sent('已收到 R4，周五前反馈复核意见。')
  assert.equal(all().filter((v) => v.commitment).length, 2)
})
import { changeTask } from '../src/worker/tasks/manual.ts'
import { versionOf } from './outbox-store.mjs'
test('4.2c、4.3c 已发承诺先到，后补历史请求不重复、不覆盖转交', async (t) => {
  const { db, sent, receive } = tasks(t)
  sent('已收到 R4，周五前反馈复核意见。')
  const list = () => rebuild(db, 'gmail')
  const prev = list()[0]
  changeTask(db, { action: 'wait', todo: versionOf(prev), person: 'engineer@example.test' })
  await receive('B2 地下室 R4 仅供复核，尚未获准施工，继续按 R3 施工。\n请在周五前反馈复核意见。', {
    at: base - day
  })
  const updated = list()
  assert.equal(updated.length, 1)
  assert.equal(updated[0].id, prev.id)
  assert.equal(updated[0].evidence.length, 2)
  assert.equal(updated[0].status, 'waiting')
  assert.equal(updated[0].person, 'engineer@example.test')
  assert.deepEqual(list(), updated)
})
