import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailbox } from './inbox-store.mjs'
import { mailStore } from './mail-store.mjs'
import { simulatedProvider } from '../src/worker/mail/device.ts'
import { sampleMail } from '../src/worker/mail/sample-mail.ts'
import { randomUUID } from 'node:crypto'
import { flagInput, flagOutput } from '../src/shared/inbox.ts'

function mark(client, m, action) {
  const { accountId, id, revision } = m
  return client.inbox
    .dispatch({
      kind: 'messages:change',
      input: flagInput.parse({ items: [{ accountId, id, revision }], intentId: randomUUID(), action })
    })
    .then((r) => flagOutput.parse(r.value)[0].result)
}
test('1.4a/c、C19 双机下载和多标签重放不变更服务端，一个正文、附件清单与待分析输入', async (t) => {
  const server = mailStore(t)
  const shared = { provider: simulatedProvider(server.db), now: Date.now() }
  const a = mailbox(t, shared),
    b = mailbox(t, shared)
  for (const c of [a, b]) {
    c.inbox.connect('gmail')
    await c.wait('gmail', 'completed')
    await c.run('gmail', 'refresh')
    await c.wait('gmail', 'completed')
    const entries = await c.list('gmail')
    assert.equal(entries.items.length, 9)
    const item = entries.items[0]
    assert.equal(item.unread, true)
    assert.equal((await c.list('gmail', { folderId: 'project' })).items[0].id, item.id)
    for (const [table, column, expected] of [
      ['messages', 'id', 1],
      ['message_locations', 'message_id', 2],
      ['index_changes', 'object_key', 1],
      ['attachments', 'message_id', 1]
    ]) {
      assert.equal(
        c.db
          .prepare('SELECT count(*) FROM ' + table + ' WHERE account_id=? AND ' + column + '=?')
          .pluck()
          .get('gmail', item.id),
        expected
      )
    }
    assert.equal(
      c.db
        .prepare('SELECT count(*) FROM messages WHERE account_id=? AND plain IS NOT NULL AND id=?')
        .pluck()
        .get('gmail', item.id),
      1
    )
  }
  assert.equal(server.db.prepare('SELECT count(*) FROM simulation_events').pluck().get(), 0)
  const original = (await a.list('gmail')).items[0]
  assert.ok((await mark(a, original, 'seen')).ok)
  assert.equal((await mark(a, original, 'unseen')).error.code, 'CONFLICT')
  assert.ok((await mark(a, (await a.list('gmail')).items[0], 'star')).ok)
  await b.run('gmail', 'refresh')
  await b.wait('gmail', 'completed')
  const m = (await b.list('gmail', { folderId: 'project' })).items[0]
  assert.ok(!m.unread && m.flagged)
  assert.equal((await b.list('gmail', { unread: true })).items.length, 2)
  assert.equal((await mark(b, { ...m, accountId: '163' }, 'unseen')).ok, false)
  assert.equal(server.db.prepare('SELECT count(*) FROM simulation_events').pluck().get(), 2)
})
test('C03 手机已读、网页标星与移动，两个客户端各自保留附件信身份，Sent 重放核对收件人和修正 PDF', async (t) => {
  let replied = false
  const now = Date.now()
  const server = mailStore(t)
  const provider = simulatedProvider(server.db, (account) => {
    const data = sampleMail(account)
    if (replied && account.id === '163') {
      const [sent] = data.get('sent')
      data
        .get('sent')
        .push({
          uid: 31,
          files: {},
          mail: {
            ...sent.mail,
            subject: 'Re: 发票核对与报销进度',
            messageIds: ['<mobile.31@example.test>'],
            inReplyTo: '<sample.7@example.test>',
            to: ['wang@example.test'],
            text: '请查收修正文件',
            html: '<p>请查收修正文件</p>',
            sentAt: now,
            receivedAt: now,
            parts: [{ partId: '1', filename: '发票修正.pdf', mime: 'application/pdf', size: 205 }]
          }
        })
    }
    return data
  })
  const clients = [mailbox(t, { provider, now }), mailbox(t, { provider, now })]
  const ids = []
  for (const c of clients) {
    c.inbox.connect('163')
    await c.wait('163', 'completed')
    ids.push((await c.list('163')).items[0].id)
  }
  const account = clients[0].db.prepare("SELECT * FROM accounts WHERE id='163'").get()
  const p = { folder: 'inbox', uid: 7 }
  assert.ok(provider.apply(account, { ...p, kind: 'mark', flag: 'seen', value: true }, '1'))
  assert.ok(provider.apply(account, { ...p, kind: 'mark', flag: 'starred', value: true }, '2'))
  assert.ok(
    provider.apply(account, { ...p, kind: 'relocate', to: { folder: '项目资料', uid: 81 } }, '3')
  )
  replied = true
  for (const [i, c] of clients.entries()) {
    for (let n = 0; n < 2; n++) {
      await c.run('163', 'refresh')
      await c.wait('163', 'completed')
      const moved = (await c.list('163', { folderId: 'project' })).items
      assert.equal(moved.length, 1)
      assert.equal(moved[0].id, ids[i])
      assert.ok(moved[0].flagged && !moved[0].unread)
      assert.equal((await c.list('163')).items.length, 6)
      const sent = (await c.list('163', { folderId: 'sent' })).items
      assert.equal(sent.length, 2)
      const row = c.db
        .prepare(
          `SELECT m.recipients_json,a.filename,m.thread_id FROM messages m JOIN attachments a ON a.message_id=m.id AND a.account_id=m.account_id WHERE m.account_id='163' AND m.id=?`
        )
        .get(sent[0].id)
      assert.deepEqual(JSON.parse(row.recipients_json).to, ['wang@example.test'])
      assert.equal(row.filename, '发票修正.pdf')
      assert.equal(
        row.thread_id,
        c.db.prepare('SELECT thread_id FROM messages WHERE id=?').pluck().get(ids[i])
      )
    }
  }
})
