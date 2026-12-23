import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailStore, sample, where } from './mail-store.mjs'
import { identityStore } from '../src/worker/mail/identity.ts'
import { create } from '../src/worker/writing/compose.ts'
import { draftView } from '../src/shared/writing.ts'

test('T2-01 C01 原信有无抄送、本人别名、重复收件人和异常 Reply-To，拒绝隔离或错账号', (t) => {
  const { db } = mailStore(t)
  const accountId = 'gmail',
    alias = 'lin@example.test',
    from = 'jean@maison.example',
    finance = 'finance@maison.example'
  db.prepare("UPDATE accounts SET profile_json=? WHERE id='gmail'").run(
    JSON.stringify({ version: 1, label: '林', aliases: [alias], signature: '林工' })
  )
  const { store } = identityStore(db)
  let uid = 0
  for (const cc of [[], [finance, alias, finance.toUpperCase(), from, '163@example.test']]) {
    const msg = {
      ...sample,
      from,
      subject: 'facture n°2026-0412',
      text: 'remise de 8 % sur le montant TTC, avant ce vendredi. mercredi prochain, 200 cartons. hidden@example.test',
      to: [alias, 'gmail@example.test'],
      cc,
      references: ['<prev@example.test>'],
      messageIds: ['<m' + ++uid + '@example.test>']
    }
    const source = { accountId, id: store(where(accountId, uid), msg) }
    const draft = (mode) => draftView.parse(create(db, { accountId, mode, source }))
    const reply = draft('replyAll')
    assert.equal(reply.envelope.identityId, alias)
    assert.deepEqual(reply.envelope.to, [{ address: from }])
    assert.deepEqual(reply.envelope.cc, cc.length ? [{ address: finance }] : [])
    assert.deepEqual(reply.envelope.bcc, [])
    assert.equal(reply.editor.signature, '林工')
    assert.deepEqual(reply.original.references, [...msg.references, ...msg.messageIds])
    assert.equal(reply.original.inReplyTo, msg.messageIds[0])
    assert.deepEqual(draft('reply').envelope.cc, [])
    const forward = draft('forward')
    assert.deepEqual(forward.envelope.to, [])
    assert.equal(forward.original.inReplyTo, undefined)
    assert.ok(forward.editor.quote.includes('200 cartons'))
    assert.equal(create(db, { mode: 'reply', accountId: '163', source }), undefined)
    db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run('{"review":"quarantine"}', source.id)
    assert.equal(create(db, { mode: 'reply', accountId, source }), undefined)
    const replyTo = 'other@example.test'
    const risky = create(db, {
      mode: 'replyAll',
      accountId,
      source: { accountId, id: store(where(accountId, ++uid), { ...msg, replyTo }) }
    })
    assert.deepEqual(risky.envelope.to, [])
    assert.equal(risky.original.replyTo, replyTo)
  }
  assert.deepEqual(create(db, { accountId, mode: 'new' }).envelope.to, [])
  assert.equal(create(db, { accountId, mode: 'new', source: { accountId, id: 'fake' } }), undefined)
})
