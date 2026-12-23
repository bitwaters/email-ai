import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './write-store.mjs'
import { queue, wire, deliver } from './outbox-store.mjs'
import { row, frozen, view, submit } from '../src/worker/writing/outbox.ts'
import { hash } from '../src/worker/writing/check.ts'
import { reconcile, stop, evidence, redraft } from '../src/worker/writing/sent.ts'
test('T2-11 仅修复副本，APPEND 响应丢失先查重，服务商自动保存不追加', async (t) => {
  for (const provider of ['gmail', '163']) {
    const c = fixture(t),
      { db, d } = c
    d.accountId = provider
    d.envelope.identityId = provider + '@example.test'
    const { item } = await queue(c)
    const server = wire()
    assert.equal((await deliver(c, item, server)).state, 'accepted')
    const count = () => db.prepare('SELECT count(*) FROM simulated_sent').pluck().get()
    reconcile(db, item, { failAppend: true })
    assert.equal(view(db, item).copyState, provider === 'gmail' ? 'unknown' : 'failed')
    assert.equal(count(), 0)
    reconcile(db, item, { providerSaved: true, loseAppend: true })
    assert.equal(view(db, item).copyState, provider === 'gmail' ? 'saved' : 'unknown')
    reconcile(db, item)
    assert.equal(view(db, item).copyState, 'saved')
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(), 1)
    assert.equal(
      db.prepare('SELECT origin FROM simulated_sent').pluck().get(),
      provider === 'gmail' ? 'provider' : 'append'
    )
    assert.equal(count(), 1)
    assert.equal(server.sink.messages.length, 1)
  }
})
test('T2-11 终答丢失无 Sent，核对后单独决定停止追查，显式另发创建新版本', async (t) => {
  const c = fixture(t),
    { db, vault } = c
  const { item } = await queue(c)
  const server = wire({ loseFinal: true })
  const result = await deliver(c, item, server)
  assert.equal(result.state, 'unknown')
  assert.throws(() => stop(db, result, true))
  reconcile(db, item)
  const reviewed = view(db, item)
  assert.throws(() => stop(db, reviewed, false))
  const stopped = stop(db, reviewed, true)
  assert.ok(stopped.stoppedAt)
  assert.equal(stopped.results[0].state, 'unknown')
  assert.throws(() => db.exec('UPDATE outbox SET stopped_at=NULL'))
  await submit(db, vault, item, { transport: server.transport })
  assert.equal(server.sink.messages.length, 1)
  const fresh = redraft(db, stopped)
  assert.equal(fresh.revision, 2)
  assert.equal(fresh.privateState.priorSend, item.id)
})
test('T2-11 退信只影响具体对象，错误证据拒绝', async (t) => {
  const c = fixture(t),
    { db, d } = c
  d.envelope.cc = [{ address: 'li@example.test' }]
  const { item } = await queue(c)
  await deliver(c, item)
  const r = row(db, item)
  const proof = {
    messageId: r.message_id_header,
    from: d.envelope.identityId,
    hash: hash(frozen(r).content),
    address: 'li@example.test',
    at: 7500,
    result: 'bounced'
  }
  assert.throws(() => evidence(db, item, { ...proof, messageId: '<wrong@example.test>' }))
  evidence(db, item, proof)
  assert.deepEqual(
    view(db, item).results.map((r) => r.state),
    ['accepted', 'bounced']
  )
  assert.equal(db.prepare('SELECT count(*) FROM send_attempts').pluck().get(), 1)
})
