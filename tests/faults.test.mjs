import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { createTransport } from 'nodemailer'
import { fixture } from './write-store.mjs'
import { queue, wire, another, choice, versionOf, deliver } from './outbox-store.mjs'
import { mailStore, openCore, sample, where } from './mail-store.mjs'
import { simulate } from '../src/worker/mail/simulator.ts'
import { identityStore } from '../src/worker/mail/identity.ts'
import { graphOnce } from '../src/worker/mail/probe.ts'
import { removalService } from '../src/worker/mail/removal.ts'
import {
  submit,
  advance,
  enqueue,
  view,
  confirm,
  cancel,
  row,
  frozen
} from '../src/worker/writing/outbox.ts'
import { recoverQueue } from '../src/worker/writing/resume.ts'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { create } from '../src/worker/writing/compose.ts'
import { strip, attach, readPart, parts } from '../src/worker/writing/parts.ts'
import { inspectSend, hash } from '../src/worker/writing/check.ts'
import { reconcile, reviewOnConnect, stop, redraft, evidence } from '../src/worker/writing/sent.ts'
import { retryApproval } from '../src/main/retry.mts'
const A = 'wang@example.test',
  B = 'bcc@example.test',
  C = 'cc@example.test'
function audit(t, c, service, name, counts, expected) {
  const { envelopes, messages } = service.sink
  const count = (table) =>
    c.db
      .prepare('SELECT count(*) FROM ' + table)
      .pluck()
      .get()
  const values = [count('outbox'), envelopes.length, messages.length, count('simulated_sent')]
  const refs = count('draft_attachments')
  t.diagnostic(
    JSON.stringify({
      name,
      tasks: values[0],
      network: values[1],
      accepted: values[2],
      copies: values[3],
      refs,
      envelopes
    })
  )
  assert.deepEqual(values, counts)
  assert.deepEqual(envelopes, expected)
  if (count('outbox') !== 0) assert.equal(count('send_attempts'), envelopes.length)
}
const removal = (c) =>
  removalService(c.db, { disconnect: async () => {}, purge: () => {}, cleanup: async () => {} })
const remove = (service, action = 'disconnect') =>
  service.remove({ ...service.inspect('gmail').value, action, approvalId: randomUUID() })
function reconnect(db) {
  db.exec("UPDATE accounts SET revision=revision+1,disconnected=0 WHERE id='gmail'")
  reviewOnConnect(db, 'gmail')
}
function restart(t, c) {
  c.db.close()
  c.db = openCore({ ...c.vault, fresh: false })
  const db = c.db
  t.after(() => {
    if (db.open) db.close()
  })
  recoverQueue(db)
}
const resume = (c, s, at = 8000) =>
  confirm(
    c.db,
    c.vault,
    { ...versionOf(s), intentId: randomUUID(), action: 'resume' },
    s.reviewKey,
    () => at
  )
async function withFiles(c) {
  const { d, db, vault } = c
  const file = await attach(db, vault, {
    draft: saveDraft(db, d),
    ticket: randomUUID(),
    inline: false,
    bytes: Buffer.from('200 箱'),
    name: '装运.txt',
    mime: 'text/plain'
  })
  const ticket = randomUUID()
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
  const doc = {
    ...d.editor.doc,
    content: [
      ...d.editor.doc.content,
      { type: 'image', attrs: { src: 'cid:' + ticket + '@relay.local', width: 240 } }
    ]
  }
  const saved = await attach(db, vault, {
    draft: versionOf(file),
    ticket,
    inline: true,
    bytes,
    name: '截图.png',
    mime: 'image/png',
    doc
  })
  return versionOf(saved)
}
test('2.3a/c/e 十封排队及逐封撤回，冻结附件与正文不能增删替换', async (t) => {
  const c = fixture(t),
    { db, vault } = c,
    service = wire()
  const draft = await withFiles(c)
  const q = await choice(c, draft)
  const [a, b] = await Promise.all([1, 2].map(() => enqueue(db, vault, q, true, () => 1000)))
  assert.deepEqual(a, b)
  const batch = [
    a,
    ...(await Promise.all(Array.from({ length: 9 }, () => queue(c, another(c.d))))).map((r) => r.item)
  ]
  assert.equal(frozen(row(db, a)).content.files.length, 2)
  for (const sql of [
    "UPDATE outbox SET frozen_json='{}'",
    "UPDATE draft_attachments SET blob_id='b'",
    "INSERT INTO draft_attachments SELECT account_id,draft_id,revision,'extra',blob_id,meta_json FROM draft_attachments WHERE revision=3 LIMIT 1",
    'DELETE FROM draft_attachments WHERE revision=3'
  ])
    assert.throws(() => db.exec(sql))
  for (const item of batch) {
    const r = cancel(db, item, () => 5900)
    assert.equal(r.state, 'cancelled')
    await deliver(c, r, service)
  }
  audit(t, c, service, '2.3a/c/e', [10, 0, 0, 0], [])
})
test('2.3b 风险逐项计数，未授权的检查不能入队', async (t) => {
  for (const [name, patch, expected] of [
    ['忘带附件', 'Veuillez voir ci-joint', /附件/],
    ['敏感', '保密 付款', /敏感/],
    ['异常回复', 'Reply-To', /Reply-To/],
    ['变更', '变更 80%', /上一版/]
  ]) {
    const c = fixture(t),
      { db, vault } = c,
      service = wire()
    let draft = c.d
    if (name === '异常回复') {
      const id = identityStore(db).store(where('gmail', 1), { ...sample, replyTo: 'other@example.test' })
      draft = strip(
        create(db, { accountId: 'gmail', mode: 'reply', source: { accountId: 'gmail', id } })
      )
      draft.envelope.to = [{ address: sample.from }]
    }
    if (name === '敏感') draft.envelope.to = [{ address: 'new@other.example' }]
    if (name === '变更') Object.assign(draft, saveDraft(db, draft))
    draft.envelope.subject = patch
    const version = saveDraft(db, draft)
    const risk = await inspectSend(db, vault, version, false)
    assert.match(risk.detail, expected)
    await assert.rejects(enqueue(db, vault, await choice(c, version), false))
    audit(t, c, service, '2.3b ' + name, [0, 0, 0, 0], [])
  }
})
test('2.3d 已接受后迟到点击，跨邮箱同 ID 同版本与明确另发', async (t) => {
  const c = fixture(t),
    { db, vault, d } = c,
    service = wire()
  const { item, request, draft } = await queue(c)
  const accepted = await deliver(c, item, service)
  assert.equal((await enqueue(db, vault, request, false)).id, item.id)
  await assert.rejects(enqueue(db, vault, await choice(c, draft), true))
  const other = saveDraft(db, {
    ...d,
    accountId: '163',
    envelope: { ...d.envelope, identityId: '163@example.test' }
  })
  await assert.rejects(enqueue(db, vault, { ...request, draft: other }, true))
  audit(t, c, service, '2.3d 迟到与跨账号', [1, 1, 1, 0], [[A]])
  const fresh = redraft(db, accepted)
  const copy = await enqueue(db, vault, await choice(c, versionOf(fresh)), true, () => 1000)
  await deliver(c, copy, service)
  audit(t, c, service, '2.3d 另发', [2, 2, 2, 0], [[A], [A]])
})
test('2.3f 离线后身份、权限、附件、风险策略变化阻止领取', async (t) => {
  for (const scenario of ['身份', '权限', '附件', '策略']) {
    const c = fixture(t),
      { db, vault } = c,
      service = wire()
    const draft = await withFiles(c)
    const item = await enqueue(db, vault, await choice(c, draft), true, () => 1000)
    await advance(db, vault, item, false, 6000)
    if (scenario === '身份')
      db.exec("UPDATE accounts SET address='changed@example.test' WHERE id='gmail'")
    if (scenario === '权限') db.exec("DELETE FROM account_capabilities WHERE account_id='gmail'")
    if (scenario === '附件')
      await writeFile(
        join(vault.dir, 'objects', db.prepare('SELECT object_key FROM blobs LIMIT 1').pluck().get()),
        Buffer.alloc(160)
      )
    if (scenario === '策略')
      db.exec(`INSERT INTO rules VALUES('r','gmail','send_protection','{}','{"strict":true}',1,1)`)
    assert.equal((await deliver(c, item, service, 601000)).state, 'confirm')
    audit(t, c, service, '2.3f ' + scenario, [1, 0, 0, 0], [])
  }
})
test('2.3g/h 10 分钟只发一次，31 分钟或跨日须复核', async (t) => {
  for (const minutes of [10, 31, -1]) {
    const c = fixture(t),
      { db, vault } = c,
      service = wire()
    const start = new Date(2026, 0, 1, minutes === -1 ? 23 : 12, 59).getTime()
    const at = start + (minutes === -1 ? 2 : minutes) * 60000
    const { item } = await queue(c, c.d, {}, () => start)
    await advance(db, vault, item, false, start + 5000)
    const r = await deliver(c, item, service, at)
    if (minutes !== 10) {
      assert.equal(r.state, 'confirm')
      audit(t, c, service, '2.3h ' + minutes, [1, 0, 0, 0], [])
      await resume(c, r, at)
    }
    await deliver(c, item, service, at)
    await deliver(c, item, service, at)
    audit(t, c, service, '2.3g/h ' + minutes, [1, 1, 1, 0], [[A]])
  }
})
async function networkFault(t, mode) {
  const sink = { messages: [], envelopes: [] }
  if (mode === 'smtp') return wire({ loseFinal: true })
  if (mode === 'pool')
    return {
      sink,
      transport: async ({ from, to, raw }) => {
        sink.loseFinal = true
        const peer = await simulate({ provider: '163', sink })
        const smtp = createTransport({
          host: '127.0.0.1',
          port: peer.fixture.smtpPort,
          secure: true,
          tls: { ca: peer.fixture.ca, servername: 'localhost' },
          auth: { user: 'test', pass: 'simulated' },
          pool: true,
          maxRequeues: 0,
          maxConnections: 1,
          disableFileAccess: true,
          disableUrlAccess: true,
          socketTimeout: 5000
        })
        try {
          await assert.rejects(smtp.sendMail({ envelope: { from, to }, raw }))
        } finally {
          smtp.close()
          peer.close()
        }
        return { channel: 'smtp', code: 0, states: new Map() }
      }
    }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const data = JSON.parse(body)
    sink.envelopes.push(data.message.toRecipients.map((v) => v.emailAddress.address))
    sink.messages.push(body)
    res.writeHead(mode, { 'Retry-After': '0' }).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return {
    sink,
    transport: async ({ to }) => {
      const result = await graphOnce(server.address().port, to)
      assert.equal(result, mode === 202 ? 'accepted' : 'unknown')
      return { channel: 'graph', code: mode, states: new Map() }
    }
  }
}
test('2.3i/k SMTP 丢终答、池中连接丢失、Graph 504 与 202，重启无副本', async (t) => {
  for (const mode of ['smtp', 'pool', 504, 202]) {
    const c = fixture(t),
      service = await networkFault(t, mode)
    if (typeof mode === 'number') {
      c.d.accountId = 'graph'
      c.d.envelope.identityId = 'graph@example.test'
    }
    const { item } = await queue(c)
    const r = await deliver(c, item, service)
    assert.equal(r.state, mode === 202 ? 'accepted' : 'unknown')
    assert.equal(r.results[0].state, 'unknown')
    reconcile(c.db, item)
    restart(t, c)
    await advance(c.db, c.vault, item, false, 8000)
    await deliver(c, item, service, 9000)
    await assert.rejects(resume(c, view(c.db, item)))
    audit(t, c, service, '2.3i/k ' + mode, [1, 1, 1, 0], [[A]])
  }
})
test('2.3j/n 服务商保存、补存失败、响应丢失和逐人退信', async (t) => {
  for (const id of ['gmail', '163']) {
    const c = fixture(t),
      { db, d } = c,
      service = wire()
    d.accountId = id
    d.envelope.identityId = id + '@example.test'
    d.envelope.cc = [{ address: C }]
    const { item } = await queue(c)
    await deliver(c, item, service)
    if (id === '163') {
      reconcile(db, item, { failAppend: true })
      audit(t, c, service, '2.3j 补存失败', [1, 1, 1, 0], [[A, C]])
      reconcile(db, item, { loseAppend: true })
      assert.equal(view(db, item).copyState, 'unknown')
    } else reconcile(db, item, { providerSaved: true })
    reconcile(db, item)
    audit(t, c, service, '2.3j ' + id, [1, 1, 1, 1], [[A, C]])
    const r = row(db, item)
    evidence(db, item, {
      messageId: r.message_id_header,
      from: d.envelope.identityId,
      hash: hash(frozen(r).content),
      address: C,
      at: 9000,
      result: 'bounced'
    })
    await deliver(c, item, service)
    assert.deepEqual(
      view(db, item).results.map((a) => a.state),
      ['accepted', 'bounced']
    )
    audit(t, c, service, '2.3n ' + id, [1, 1, 1, 1], [[A, C]])
  }
})
test('2.3l 混合接受、失败、未知，不能加入其他任何地址，重试中断只改其本人', async (t) => {
  const c = fixture(t),
    { db, d, vault } = c,
    service = wire({ reject: [B] })
  d.envelope.cc = [{ address: C }]
  d.envelope.bcc = [{ address: B }]
  const { item } = await queue(c)
  await advance(db, vault, item, true, 6000)
  for (const actual of [
    [B, C],
    [A, C],
    [A, B, C, 'other@example.test'],
    [A, A, C, B]
  ]) {
    await assert.rejects(submit(db, vault, item, { transport: service.transport, actual }))
    audit(t, c, service, '2.3l 拒绝 ' + actual.join(','), [1, 0, 0, 0], [])
  }
  // The test service withholds evidence for just C after a real loopback DATA.
  const mixed = await submit(db, vault, item, {
    transport: async (packet) => {
      const outcome = await service.transport(packet)
      outcome.states.delete(C)
      return outcome
    }
  })
  assert.deepEqual(
    mixed.results.map((r) => r.state),
    ['accepted', 'unknown', 'failed']
  )
  const retry = (recipientAddresses) =>
    confirm(
      db,
      vault,
      { ...versionOf(mixed), intentId: randomUUID(), action: 'retryFailed', recipientAddresses },
      mixed.reviewKey
    )
  for (const wrong of [[A], [C], [B, C], [B, B], [B, 'other@example.test']])
    await assert.rejects(retry(wrong))
  const next = await retry([B])
  for (const actual of [[C], [B, C], [B, A], [B, B]])
    await assert.rejects(submit(db, vault, next, { actual, transport: service.transport }))
  audit(t, c, service, '2.3l 未授权子集', [1, 1, 1, 0], [[A, C, B]])
  service.sink.reject = []
  db.exec(
    "CREATE TEMP TRIGGER interruption BEFORE UPDATE ON send_attempts BEGIN SELECT RAISE(ABORT,'shutdown'); END"
  )
  await assert.rejects(submit(db, vault, next, { transport: service.transport }), /shutdown/)
  restart(t, c)
  assert.deepEqual(
    view(c.db, item).results.map((r) => r.state),
    ['accepted', 'unknown', 'unknown']
  )
  audit(t, c, service, '2.3l 部分重试中断', [1, 2, 2, 0], [[A, C, B], [B]])
})
test('2.3m 提交中进程退出，重授权和普通继续均无重投', async (t) => {
  const c = fixture(t),
    service = wire()
  const { item } = await queue(c)
  c.db.exec(
    "CREATE TEMP TRIGGER interruption BEFORE UPDATE ON send_attempts BEGIN SELECT RAISE(ABORT,'shutdown'); END"
  )
  await assert.rejects(deliver(c, item, service), /shutdown/)
  assert.equal(view(c.db, item).state, 'submitting')
  restart(t, c)
  reconnect(c.db)
  await assert.rejects(resume(c, view(c.db, item)))
  await deliver(c, item, service)
  assert.equal(view(c.db, item).state, 'unknown')
  audit(t, c, service, '2.3m', [1, 1, 1, 0], [[A]])
})
test('2.3o 断开后暂停领取，重连、重启等待复核', async (t) => {
  for (const state of ['undo', 'offline']) {
    const c = fixture(t),
      service = wire()
    const { item } = await queue(c)
    if (state === 'offline') await advance(c.db, c.vault, item, false, 6000)
    assert.equal(view(c.db, item).state, state)
    assert.ok((await remove(removal(c))).ok)
    assert.equal(view(c.db, item).state, 'confirm')
    await deliver(c, item, service)
    reconnect(c.db)
    restart(t, c)
    await deliver(c, item, service)
    assert.equal(view(c.db, item).state, 'confirm')
    audit(t, c, service, '2.3o ' + state, [1, 0, 0, 0], [])
  }
})
test('2.3p/q 未知阻止清除，取消决定不改变结果，重连查证，显式停止后永久不可提交', async (t) => {
  const c = fixture(t),
    service = wire({ loseFinal: true })
  const { item } = await queue(c)
  await deliver(c, item, service)
  let manager = removal(c)
  assert.equal(manager.inspect('gmail').value.unresolvedSends, 1)
  assert.equal((await remove(manager, 'purgeLocal')).error.code, 'POLICY')
  assert.ok((await remove(manager)).ok)
  restart(t, c)
  reconnect(c.db)
  const reviewed = view(c.db, item)
  assert.ok(reviewed.reviewed)
  const approvals = retryApproval()
  const send = versionOf(reviewed)
  const choice = { purpose: 'stopTracking', send }
  approvals.observe(reviewed)
  assert.equal(await approvals.confirm(choice, async () => false), undefined)
  assert.equal((await remove(removal(c), 'purgeLocal')).error.code, 'POLICY')
  await assert.rejects(resume(c, reviewed))
  await deliver(c, item, service)
  audit(t, c, service, '2.3q 重连', [1, 1, 1, 0], [[A]])
  const approvalId = await approvals.confirm(
    choice,
    async (warning) => warning.includes('永久禁止') && warning.includes(A)
  )
  assert.ok(approvalId)
  const stopped = stop(c.db, send, approvals.consume({ send, approvalId }) === 'stop')
  assert.equal(stopped.state, 'unknown')
  assert.equal(approvals.consume({ send, approvalId }), '')
  assert.equal(removal(c).inspect('gmail').value.stoppedSends, 1)
  restart(t, c)
  reconnect(c.db)
  await deliver(c, item, service)
  await assert.rejects(resume(c, view(c.db, item)))
  assert.equal(view(c.db, item).stoppedAt, stopped.stoppedAt)
  audit(t, c, service, '2.3p 保留证据', [1, 1, 1, 0], [[A]])
  manager = removal(c)
  const preview = manager.inspect('gmail').value
  assert.equal(preview.unresolvedSends, 0)
  assert.equal(preview.stoppedSends, 1)
  assert.ok((await remove(manager, 'purgeLocal')).ok)
  assert.ok(c.db.prepare("SELECT 1 FROM accounts WHERE id='163'").get())
  audit(t, c, service, '2.3p 再确认清除', [0, 1, 1, 0], [[A]])
})
test('2.3r 断开、取消、事务失败后草稿和独立对象可读，清除范围隔离', async (t) => {
  const c = fixture(t),
    { db, vault, d } = c,
    service = wire()
  const { db: server } = mailStore(t)
  server.prepare("INSERT INTO simulated_drafts VALUES('gmail','r',1,'{}')").run()
  const draft = await withFiles(c)
  const other = saveDraft(db, {
    ...another(d),
    accountId: '163',
    envelope: { ...d.envelope, identityId: '163@example.test' }
  })
  const item = await enqueue(db, vault, await choice(c, draft), true, () => 1000)
  const manager = removal(c)
  const snapshot = async () => {
    const files = parts(db, draft)
    assert.deepEqual(
      files.map((f) => f.inline),
      [false, true]
    )
    return {
      content: loadDraft(db, draft),
      files,
      checks: await Promise.all(files.map(async (f) => hash(await readPart(db, vault, 'gmail', f))))
    }
  }
  const before = await snapshot()
  assert.ok((await remove(manager)).ok)
  const plan = manager.inspect('gmail').value
  assert.equal(plan.localDrafts, 1)
  assert.equal(plan.localFiles, 2)
  assert.deepEqual(await snapshot(), before)
  db.exec(
    "CREATE TEMP TRIGGER rollback BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT,'INTERRUPTED'); END"
  )
  assert.equal((await remove(manager, 'purgeLocal')).error.code, 'STORAGE')
  assert.deepEqual(await snapshot(), before)
  assert.equal(view(db, item).state, 'confirm')
  audit(t, c, service, '2.3r 回滚', [1, 0, 0, 0], [])
  db.exec('DROP TRIGGER rollback')
  const clean = removalService(db, {
    disconnect: async () => {},
    purge: () => {},
    cleanup: async () => {
      const { discard } = await import('../src/worker/storage/objects.ts')
      for (const key of db.prepare('SELECT object_key FROM object_cleanup').pluck().all()) {
        await discard(vault, key)
        db.prepare('DELETE FROM object_cleanup WHERE object_key=?').run(key)
      }
    }
  })
  assert.ok((await remove(clean, 'purgeLocal')).ok)
  assert.ok(loadDraft(db, other))
  assert.equal(server.prepare('SELECT count(*) FROM simulated_drafts').pluck().get(), 1)
  assert.equal(db.prepare('SELECT count(*) FROM draft_attachments').pluck().get(), 0)
  audit(t, c, service, '2.3r 清除后', [0, 0, 0, 0], [])
})
test('明确拒绝，临时失败最多三次，永久拒绝只能另建草稿', async (t) => {
  for (const temporary of [true, false]) {
    const c = fixture(t),
      { db, vault } = c,
      service = wire({ reject: [A], temporary })
    const { item } = await queue(c)
    await deliver(c, item, service)
    for (const at of [36000, 96000, 256000]) await deliver(c, item, service, at)
    const failed = view(db, item)
    assert.equal(failed.state, 'failed')
    const n = temporary ? 3 : 1
    audit(
      t,
      c,
      service,
      temporary ? '451 有界' : '550 永久',
      [1, n, 0, 0],
      Array.from({ length: n }, () => [A])
    )
    if (!temporary)
      await assert.rejects(
        confirm(
          db,
          vault,
          {
            ...versionOf(failed),
            intentId: randomUUID(),
            action: 'retryFailed',
            recipientAddresses: [A]
          },
          failed.reviewKey
        )
      )
  }
})
