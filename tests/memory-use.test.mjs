import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aiStore, candidate } from './ai-store.mjs'
import { change, preview, rememberBehavior, records } from '../src/worker/ai/memory.ts'
import { setPolicy } from '../src/worker/ai/access.ts'
import { review } from '../src/worker/reading/risk.ts'
import { fixture } from './write-store.mjs'
import { queue } from './outbox-store.mjs'
import { identityStore } from '../src/worker/mail/identity.ts'
import { where, sample } from './mail-store.mjs'
import { create } from '../src/worker/writing/compose.ts'
import { advance, view, projection } from '../src/worker/writing/outbox.ts'
import { strip } from '../src/worker/writing/parts.ts'
import { cloudDrafts } from '../src/worker/writing/cloud.ts'
import { labels } from '../src/shared/ai.ts'
const entry = { scope: 'account', category: 'term', text: 'RFI 专用译法', name: '', localOnly: true }
const write = (db, patch = {}, accountId = 'gmail') =>
  change(db, { accountId, action: 'save', item: { ...entry, ...patch } })
test('T3-07 C16 八类开关、具名范围、账号开关、会话与全局偏好', (t) => {
  const { db, msg, grant } = aiStore(t)
  grant()
  db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run('{"project":"B2"}', msg.id)
  for (const category of Object.keys(labels)) {
    const scope =
      { style: 'global', project: 'project', contact: 'contact', session: 'session' }[category] ??
      'account'
    const name = { contact: 'wang@example.test', project: 'B2', session: 'here' }[scope] ?? ''
    const n = write(db, { scope, category, name, text: category })
    if (n.state === 'pending') change(db, { action: 'confirm', accountId: 'gmail', target: n }, true)
  }
  const get = (opts = {}) =>
    preview(db, 'gmail', { source: msg, session: 'here', ...opts }, true).map((n) => n.category)
  assert.equal(get().length, 8)
  for (const category of Object.keys(labels)) {
    setPolicy(db, 'gmail', { disabledMemory: [category] })
    assert.equal(get().includes(category), false)
    assert.equal(get().length, 7)
  }
  setPolicy(db, 'gmail', { disabledMemory: [] })
  assert.equal(get({ source: undefined, session: 'other' }).length, 5)
  assert.deepEqual(
    preview(db, '163', {}, true).map((n) => n.category),
    ['style']
  )
  setPolicy(db, 'gmail', { memory: false })
  assert.deepEqual(get(), [])
  assert.throws(() => write(db), /POLICY/)
})
test('T3-07 C16 本次预览与实际模型输入一致，禁读禁写、临时、跨账号及迟到结果', async (t) => {
  const { db, msg, grant, job, engine, calls } = aiStore(t)
  grant()
  const saved = write(db)
  write(db, { text: '个人邮箱专用内容' }, '163')
  const g = engine()
  const local = { ...job, model: 'device' }
  await g.run(local).result
  assert.deepEqual(
    calls[0][1].memory,
    preview(db, 'gmail', { source: msg }, true).map(({ category, text }) => ({ category, text }))
  )
  await g.run({ ...local, noRead: true }).result
  await g.run(job).result
  assert.ok(!calls[1][1].memory && !calls[2][1].memory)
  const before = () =>
    ['memories', 'ai_results'].map((name) =>
      db
        .prepare('SELECT count(*) FROM ' + name)
        .pluck()
        .get()
    )
  const rows = before()
  for (const opt of [{ noWrite: true }, { temporary: true }, { temporary: true, noRead: true }]) {
    await g.run({ ...local, ...opt }).result
    assert.equal(!!calls.at(-1)[1].memory, !opt.noRead)
    assert.equal(rememberBehavior(db, 'gmail', entry, 9, opt), undefined)
    assert.throws(
      () => change(db, { accountId: 'gmail', action: 'save', item: entry, ...opt }),
      /POLICY/
    )
  }
  assert.deepEqual(rows, before())
  assert.doesNotMatch(JSON.stringify(calls), /个人邮箱专用/)
  const hold = Promise.withResolvers()
  const wait = engine(() => hold.promise).run({ ...local, intent: 'fresh' })
  await new Promise((r) => setImmediate(r))
  change(db, { accountId: 'gmail', action: 'correct', target: saved, text: '设计问询单' })
  hold.resolve({ candidate })
  await assert.rejects(wait.result, /STALE/)
  await g.run(local).result
  assert.equal(calls.at(-1)[1].memory[0].text, '设计问询单')
})
test('C10 来源条件收紧与删除，旧证据不再可用，另一模拟设备不共享记忆或分析', async (t) => {
  const a = aiStore(t),
    b = aiStore(t)
  a.grant()
  b.grant()
  const source = a.mail('业主正式批准按 B2 R3 施工')
  const n = write(a.db, { source, text: '正式批准按 B2 R3 施工', category: 'decision' })
  change(a.db, { action: 'confirm', accountId: 'gmail', target: n }, true)
  const used = () => preview(a.db, 'gmail', { source }, true)
  assert.equal(used().length, 1)
  await a.engine().run({ ...a.job, sources: [source], model: 'device' }).result
  assert.equal(a.db.prepare('SELECT count(*) FROM ai_results').pluck().get(), 1)
  assert.equal(b.db.prepare('SELECT count(*) FROM ai_results').pluck().get(), 0)
  assert.equal(records(b.db, 'gmail').length, 0)
  setPolicy(a.db, 'gmail', { restrictions: [{ kind: 'message', id: source.id, level: 'deny' }] })
  assert.throws(used, /POLICY/)
  assert.equal(records(a.db, 'gmail')[0].state, 'suspended')
  setPolicy(a.db, 'gmail', { restrictions: [] })
  a.db.prepare('delete from messages where id=?').run(source.id)
  assert.equal(records(a.db, 'gmail')[0].state, 'suspended')
  assert.equal(preview(a.db, 'gmail', {}, true).length, 0)
})
test('C17 隔离诈骗来源后暂停记忆、云草稿和离线队列，网络提交零', async (t) => {
  const c = fixture(t),
    { db, vault } = c
  const id = identityStore(db).store(where('gmail', 1), { ...sample, text: '请复核' })
  const source = { accountId: 'gmail', id }
  const n = write(db, { source: { id, revision: 1 } })
  change(db, { accountId: 'gmail', action: 'confirm', target: n }, true)
  const d = strip(create(db, { accountId: 'gmail', mode: 'reply', source }))
  d.editor.doc = c.d.editor.doc
  const { draft, item } = await queue(c, d)
  const cloud = cloudDrafts(db, vault)
  await cloud.resume(false)
  await cloud.sync(draft)
  assert.equal(cloud.status(draft).state, 'queued')
  assert.equal(review(db, { action: 'report', target: source }).ok, true)
  assert.equal(records(db, 'gmail')[0].state, 'suspended')
  assert.equal(view(db, item).state, 'confirm')
  await advance(db, vault, item, true, 6000)
  await cloud.resume(true)
  assert.equal(db.prepare('SELECT count(*) FROM simulated_drafts').pluck().get(), 0)
  assert.equal(db.prepare('SELECT count(*) FROM send_attempts').pluck().get(), 0)
  await assert.rejects(projection(db, vault, draft), /POLICY/)
})

test('C17 联系人记忆的来源含敏感标记，正文不同也只能本机使用', async (t) => {
  const { db, grant, mail, job, engine, calls } = aiStore(t)
  grant()
  const evidence = mail('验证码 654321')
  const n = write(db, {
    source: evidence,
    text: 'CONTACT_MARKER',
    scope: 'contact',
    name: 'wang@example.test',
    localOnly: false
  })
  change(db, { accountId: 'gmail', action: 'confirm', target: n }, true)
  const g = engine()
  await g.run({ ...job, model: 'device' }).result
  await g.run(job).result
  assert.equal(calls[0][1].memory[0].text, 'CONTACT_MARKER')
  assert.equal(calls[1][1].memory, undefined)
})
