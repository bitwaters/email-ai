import { test } from 'node:test'
import assert from 'node:assert/strict'
import { identityStore } from '../src/worker/mail/identity.ts'
import { sample, where } from './mail-store.mjs'
import { fixture } from './write-store.mjs'
import { assistant, preferences, hasProposal } from '../src/worker/ai/assistant.ts'
import { change, records } from '../src/worker/ai/memory.ts'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { inspectSend } from '../src/worker/writing/check.ts'
import { prepare, setPolicy, profiles } from '../src/worker/ai/policy.ts'
import { simulate } from '../src/worker/ai/simulated.ts'
export function setup(t) {
  const f = fixture(t),
    { db, d } = f
  const enable = (accountId, patch = {}) =>
    preferences(db, accountId, { ...preferences(db, accountId), enabled: true, ...patch })
  enable('gmail')
  const save = () => {
    const ref = saveDraft(db, d)
    d.revision = ref.revision
    return ref
  }
  const start = save()
  const req = (patch = {}) => ({
    draft: { ...start, revision: d.revision },
    jobId: crypto.randomUUID(),
    task: 'polish',
    modelRef: 'device',
    tone: 'professional',
    target: 'zh-CN',
    ...patch
  })
  const calls = []
  const answer = async (id, input) => {
    calls.push({ id, input })
    return { candidate: simulate(id, input), usage: { input: 30, output: 20 } }
  }
  return { ...f, save, enable, req, calls, answer }
}
test('C16 受控双模型使用当前手改、指令、语气与获准记忆，禁读禁写和账号隔离', async (t) => {
  const { db, d, vault, save, req, calls, answer, enable } = setup(t)
  enable('163')
  const note = (accountId, text, category = 'term') =>
    change(
      db,
      {
        accountId,
        action: 'save',
        item: { text, scope: 'account', category, name: '', localOnly: true }
      },
      true
    )
  const term = note('gmail', 'RFI 译作技术澄清单')
  note('gmail', '称呼为林工', 'style')
  note('163', 'B 私有译法')
  const writer = assistant(db, answer)
  const first = req({ task: 'compose', instruction: '只确认收到 RFI' })
  const result = await writer.suggest(first)
  assert.match(result.changes[0].replacement, /只确认收到 技术澄清单/)
  assert.ok((await inspectSend(db, vault, first.draft, false)).risks.some((v) => v.blocking))
  writer.release(first)
  d.editor.doc.content[0].content[0].text = '手改 RFI，未批准 R4'
  save()
  const again = (p = {}) => req({ modelRef: 'device-b', instruction: '只确认收到', ...p })
  const b = again()
  await writer.suggest(b)
  assert.equal(calls[1].id, 'device-b')
  assert.match(calls[1].input.blocks[0].text, /手改/)
  assert.match(JSON.stringify(calls[1].input.memory), /技术澄清单/)
  assert.match(JSON.stringify(calls[1].input.memory), /林工/)
  assert.doesNotMatch(JSON.stringify(calls), /私有译法|隐藏回译|私有要点/)
  await writer.suggest(again())
  assert.equal(calls.length, 2)
  await writer.suggest(again({ instruction: '承诺周五反馈' }))
  await writer.suggest(again({ tone: 'flexible' }))
  assert.equal(calls.length, 4)
  change(db, {
    accountId: 'gmail',
    action: 'correct',
    target: { id: term.id, revision: 1 },
    text: 'RFI 译作技术问询单'
  })
  await writer.suggest(again())
  assert.match(JSON.stringify(calls.at(-1).input), /技术问询单/)
  await writer.suggest(again({ noRead: true }))
  assert.equal(calls.at(-1).input.memory, undefined)
  const n = () => db.prepare('SELECT count(*) FROM ai_results').pluck().get()
  const before = n()
  for (const mode of [{ temporary: true }, { noWrite: true }]) await writer.suggest(again(mode))
  assert.equal(n(), before)
  const notes = records(db, 'gmail')
  assert.equal(notes.length, 2)
  const sourceId = identityStore(db).store(where('gmail', 88), sample)
  const spaces = []
  for (const model of ['device', 'device-b']) {
    assert.ok(profiles.find((p) => p.id === model).vector)
    setPolicy(db, 'gmail', { vectorModel: model, vector: true })
    spaces.push(
      prepare(db, {
        accountId: 'gmail',
        task: 'vector',
        mode: 'manual',
        sources: [{ id: sourceId, revision: 1 }]
      }).model.vector.space
    )
    assert.deepEqual(records(db, 'gmail'), notes)
  }
  assert.deepEqual(spaces, ['local/1', 'local/2'])
  assert.equal(loadDraft(db, b.draft).editor.doc.content[0].content[0].text, '手改 RFI，未批准 R4')
})
test('C16 换模型取消旧请求，迟到输出无权覆盖新版本，撤权后不能采用', async (t) => {
  const { db, d, req, save, answer, enable } = setup(t)
  const hold = Promise.withResolvers()
  const writer = assistant(db, (id, input) => (id === 'device' ? hold.promise : answer(id, input)))
  const a = req()
  const old = assert.rejects(writer.suggest(a), /CANCELLED|STALE/)
  await new Promise(setImmediate)
  d.editor.doc.content[0].content[0].text = '保留这句'
  save()
  const b = req({ modelRef: 'device-b' })
  await writer.suggest(b)
  hold.resolve({
    candidate: {
      kind: 'writing',
      changes: [{ blockId: 'p1', text: '覆盖' }],
      missing: [],
      differences: []
    }
  })
  await old
  assert.equal(writer.release(a), false)
  assert.equal(hasProposal(db, b.draft), true)
  assert.equal(loadDraft(db, b.draft).editor.doc.content[0].content[0].text, '保留这句')
  enable('gmail', { enabled: false })
  assert.throws(() => writer.locate(b), /POLICY|STALE/)
  writer.release(b)
  assert.equal(hasProposal(db, b.draft), false)
})
