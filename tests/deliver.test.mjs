import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './write-store.mjs'
import { queue, wire, another, choice, versionOf, deliver } from './outbox-store.mjs'
import { submit, advance, enqueue, view, confirm } from '../src/worker/writing/outbox.ts'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { create } from '../src/worker/writing/compose.ts'
import { strip } from '../src/worker/writing/parts.ts'
import { identityStore } from '../src/worker/mail/identity.ts'
import { sample, where } from './mail-store.mjs'
import PostalMime from 'postal-mime'
test('T2-10 首投少收件人、漏密送、增加、重复拒绝，混合结果仅重试选定对象', async (t) => {
  const c = fixture(t),
    { db, vault, d } = c
  const a = 'wang@example.test',
    b = 'Bo@example.test',
    x = 'x@example.test',
    y = 'y@example.test'
  d.envelope.cc = [{ address: b }]
  d.envelope.bcc = [{ address: x }, { address: y }]
  const { item } = await queue(c)
  await advance(db, vault, item, true, 6000)
  const { transport, sink } = wire({ reject: [x, y] })
  for (const actual of [
    [a, x, y],
    [a, b, x],
    [a, b, x, y, 'z@example.test'],
    [a, b, x, y, x]
  ]) {
    await assert.rejects(submit(db, vault, item, { actual, transport }))
    assert.equal(db.prepare('SELECT count(*) FROM send_attempts').pluck().get(), 0)
    assert.equal(sink.envelopes.length, 0)
  }
  const r = await submit(db, vault, item, { transport })
  assert.equal(r.state, 'partial')
  assert.deepEqual(
    r.results.map((v) => v.state),
    ['accepted', 'accepted', 'failed', 'failed']
  )
  const retry = (recipientAddresses) =>
    confirm(
      db,
      vault,
      { ...versionOf(r), intentId: randomUUID(), action: 'retryFailed', recipientAddresses },
      r.reviewKey
    )
  for (const chosen of [[a], [x, a], [y, y], ['no@example.test'], []])
    await assert.rejects(retry(chosen))
  const next = await retry([x])
  await assert.rejects(submit(db, vault, next, { actual: [y], transport }))
  sink.reject = []
  const last = await submit(db, vault, next, { transport })
  assert.deepEqual(
    last.results.map((v) => v.state),
    ['accepted', 'accepted', 'accepted', 'failed']
  )
  assert.deepEqual(sink.envelopes, [[a, b, x, y], [x]])
  assert.deepEqual(
    db
      .prepare('SELECT targets_json FROM send_attempts ORDER BY attempt')
      .pluck()
      .all()
      .map((s) => JSON.parse(s)),
    sink.envelopes
  )
  assert.equal(sink.messages.length, 2)
})
test('2.2c 正常实收后分别在保存、冻结中写满，保留最后成功版本', async (t) => {
  const c = fixture(t),
    { db, d, vault } = c
  const server = wire()
  const { item } = await queue(c)
  assert.equal((await deliver(c, item, server)).state, 'accepted')
  assert.equal(server.sink.messages.length, 1)
  const doc = another(d)
  const draft = saveDraft(db, doc)
  const full = (table) =>
    db.exec(
      `CREATE TEMP TRIGGER full BEFORE INSERT ON ` +
        table +
        ` BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END`
    )
  full('drafts')
  assert.throws(() => saveDraft(db, { ...doc, ...draft }), /SQLITE_FULL/)
  db.exec('DROP TRIGGER full')
  const request = await choice(c, draft)
  full('send_intents')
  await assert.rejects(enqueue(db, vault, request, true), /SQLITE_FULL/)
  assert.equal(loadDraft(db, draft).envelope.subject, doc.envelope.subject)
  for (const name of ['send_attempts', 'send_intents', 'outbox', 'outbox_recipients'])
    assert.equal(
      db
        .prepare('SELECT count(*) FROM ' + name)
        .pluck()
        .get(),
      1
    )
  assert.equal(server.sink.envelopes.length, 1)
})
test('2.1d C01 四组原信、界面草稿、冻结对象、信头及 SMTP 信封逐项核对', async (t) => {
  const c = fixture(t),
    { db } = c
  const { store } = identityStore(db)
  const accountId = 'gmail',
    alias = 'lin@example.test',
    from = 'jean@maison.example',
    finance = 'finance@maison.example'
  let n = 0
  for (const cc of [[], [finance, from, finance, alias]])
    for (const replyTo of [undefined, 'other@example.test']) {
      const msg = {
        ...sample,
        from,
        to: [alias, 'gmail@example.test'],
        cc,
        replyTo,
        subject: 'facture n°2026-0412',
        messageIds: ['<m' + ++n + '@example.test>'],
        text: '200 cartons, remise 8 %. hidden@example.test'
      }
      const source = { accountId, id: store(where(accountId, n), msg) }
      const d = create(db, { accountId, mode: 'replyAll', source })
      assert.equal(d.envelope.identityId, alias)
      assert.deepEqual(d.envelope.cc, cc.length ? [{ address: finance }] : [])
      assert.deepEqual(d.envelope.to, replyTo ? [] : [{ address: from }])
      if (replyTo) d.envelope.to.push({ address: from })
      const { item } = await queue(c, strip(d))
      const frozen = JSON.parse(
        db.prepare('SELECT frozen_json FROM outbox WHERE id=?').pluck().get(item.id)
      ).content
      assert.deepEqual(frozen.envelope.to, [from])
      assert.deepEqual(frozen.envelope.cc, cc.length ? [finance] : [])
      const server = wire()
      await deliver(c, item, server)
      assert.deepEqual(server.sink.envelopes, [[from, ...(cc.length ? [finance] : [])]])
      const mail = await PostalMime.parse(server.sink.messages[0])
      assert.equal(mail.from.address, alias)
      assert.equal(mail.inReplyTo, msg.messageIds[0])
      assert.deepEqual(
        mail.to.map((a) => a.address),
        [from]
      )
    }
})
