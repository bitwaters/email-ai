import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './write-store.mjs'
import { assistant, preferences, hasProposal } from '../src/worker/ai/assistant.ts'
import { simulate } from '../src/worker/ai/simulated.ts'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { inspectSend } from '../src/worker/writing/check.ts'
import { identityStore } from '../src/worker/mail/identity.ts'
import { sample, where } from './mail-store.mjs'
import { create } from '../src/worker/writing/compose.ts'
const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const prefs = (db, patch) =>
  preferences(db, 'gmail', { ...preferences(db, 'gmail'), enabled: true, ...patch })
const request = (draft, patch = {}) => ({
  jobId: crypto.randomUUID(),
  draft,
  task: 'translate',
  modelRef: 'device',
  target: 'en',
  ...patch
})
test('C09 生成中插段及手改，局部重定位、锚点歧义、全文失效与双重防误发', async (t) => {
  const { db, d, vault } = fixture(t)
  prefs(db)
  const nodes = (d.editor.doc.content = [para('请复核'), para('图纸'), para('手写')])
  const save = () => {
    const v = saveDraft(db, d)
    d.revision = v.revision
    return v
  }
  const original = save(),
    hold = Promise.withResolvers()
  const w = assistant(db, async (m, p) => {
    await hold.promise
    return { candidate: simulate(m, p) }
  })
  const a = request(original, { range: { from: 1, to: 8 } })
  const pending = w.suggest(a)
  await new Promise(setImmediate)
  assert.ok((await inspectSend(db, vault, original, false)).risks.some((r) => r.blocking))
  nodes.unshift(para('手改'))
  nodes[3] = para('与选区无关')
  const second = save()
  hold.resolve()
  const candidate = await pending
  assert.deepEqual(
    candidate.changes.map((c) => [c.original, c.from, c.to]),
    [
      ['请复核', 5, 8],
      ['图纸', 10, 12]
    ]
  )
  assert.ok((await inspectSend(db, vault, second, false)).risks.some((r) => r.blocking))
  assert.equal(w.locate({ ...a, draft: second }).changes[0].from, 5)
  assert.equal(loadDraft(db, second).editor.doc.content[3].content[0].text, '与选区无关')
  nodes.push(para('请复核'), para('图纸'))
  assert.throws(() => w.locate({ ...a, draft: save() }), /STALE/)
  nodes.splice(4)
  nodes[1] = para('已变化')
  assert.throws(() => w.locate({ ...a, draft: save() }), /STALE/)
  w.release(a)
  const full = request(save())
  await w.suggest(full)
  nodes.push(para('改变全文'))
  assert.throws(() => w.locate({ ...full, draft: save() }), /STALE/)
  w.release(full)
  assert.equal(hasProposal(db, full.draft), false)
  assert.equal(db.prepare('SELECT count(*) FROM outbox').pluck().get(), 0)
})
test('3.7b/g 原信变更、独立开关和断网恢复', async (t) => {
  const { db } = fixture(t)
  prefs(db)
  const id = identityStore(db).store(where('gmail', 1), {
    ...sample,
    text: '请反馈 R4 复核意见。继续按 R3 施工。'
  })
  const { original, identities, parts, ...d } = create(db, {
    accountId: 'gmail',
    mode: 'reply',
    source: { accountId: 'gmail', id }
  })
  d.editor.doc.content = [para('请复核')]
  const draft = saveDraft(db, d)
  let fail = false
  const w = assistant(db, async (m, p) => {
    if (fail) throw Error('NETWORK')
    return { candidate: simulate(m, p) }
  })
  const r = request(draft, { task: 'reply', instruction: '已收到 R4', range: { from: 1, to: 4 } })
  await w.suggest(r)
  db.prepare('UPDATE messages SET revision=2 WHERE id=?').run(id)
  assert.throws(() => w.locate(r), /POLICY|STALE/)
  w.release(r)
  prefs(db, { translation: false })
  await assert.rejects(w.suggest(request(draft)), /POLICY/)
  await w.suggest(r)
  w.release(r)
  prefs(db, { writing: false, translation: true })
  await assert.rejects(w.suggest(r), /POLICY/)
  const a = request(draft)
  await w.suggest(a)
  w.release(a)
  fail = true
  await assert.rejects(w.suggest(request(draft, { temporary: true })), /UNAVAILABLE|NETWORK/)
  assert.equal(hasProposal(db, draft), false)
  assert.equal(loadDraft(db, draft).editor.doc.content[0].content[0].text, '请复核')
})
