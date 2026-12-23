import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aiStore, candidate } from './ai-store.mjs'
import { partGrant, setPolicy } from '../src/worker/ai/policy.ts'
test('C18 同步与自动分析、向量范围独立，默认不披露', async (t) => {
  const { job, engine, grant, calls, mail, db } = aiStore(t)
  const g = engine(async (id, p) => ({
    candidate: id === 'embed' ? { kind: 'vector', space: 'mock/1', vectors: [[1, 0, 1]] } : candidate
  }))
  const denied = (j) => assert.throws(() => g.run(j), /POLICY/)
  const auto = { ...job, mode: 'automatic' }
  const vector = { ...auto, task: 'vector' }
  const old = { ...auto, sources: [mail('请检查旧信', 31)] }
  const other = { ...job, accountId: '163', sources: [mail('个人资料', 1, '163')] }
  denied(job)
  setPolicy(db, 'gmail', { enabled: true, providers: ['standard'] })
  denied(job)
  assert.equal(calls.length, 0)
  grant({ automatic: true })
  await g.run({ ...auto, sources: [mail('请看边界', 30)] }).result
  denied(old)
  denied(other)
  denied(vector)
  denied({ ...auto, mode: 'initial' })
  for (const text of ['验证码 123456', '立即退订', '自动回复'])
    denied({ ...auto, sources: [mail(text)] })
  await g.run({ ...old, mode: 'manual' }).result
  assert.equal(calls.length, 2)
  grant({ vector: true, automatic: false })
  denied(auto)
  await g.run(vector).result
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['standard', 'standard', 'embed']
  )
})
test('C17 附件授权绑定账号、内容、来源和形态，切换模型不可扩大权限', async (t) => {
  const { job, engine, grant, calls, msg, db } = aiStore(t)
  const forms = { fragment: '片段-A', original: '原件-B', image: '图片-C' }
  const save = db.prepare("UPDATE attachments SET extraction_json=? WHERE id='file'")
  db.prepare(
    "INSERT INTO attachments(account_id,id,message_id,part_id,kind,state,extraction_json) VALUES('gmail','file',?,'1','attachment','available',?)"
  ).run(msg.id, JSON.stringify(forms))
  const g = engine()
  grant()
  for (const [form, text] of Object.entries(forms)) {
    const ref = { ...msg, part: { id: 'file', form } }
    const j = { ...job, sources: [ref], task: form === 'image' ? 'vision' : 'analysis' }
    assert.throws(() => g.run(j), /POLICY/)
    await g.run({ ...j, model: 'device' }).result
    grant({ allowParts: [partGrant('gmail', ref, text)] })
    await g.run(j).result
    assert.deepEqual(calls.at(-1)[1].blocks, [{ blockId: 'b1', form, text }])
    save.run(JSON.stringify({ ...forms, [form]: '已替换' }))
    assert.throws(() => g.run(j), /POLICY/)
    save.run(JSON.stringify(forms))
  }
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['device', 'standard', 'device', 'standard', 'device', 'plus']
  )
})
test('C18 仅本机任务故障时不转云，账号、项目、用途、服务与联系人限制逐级取严', async (t) => {
  const { grant, job, engine, calls, db, msg, mail } = aiStore(t)
  const g = engine(async () => {
    throw Error('sensitive error')
  })
  grant({ preset: 'local' })
  await assert.rejects(g.run(job).result, /UNAVAILABLE/)
  assert.throws(() => g.run({ ...job, model: 'plus' }), /POLICY/)
  db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run('{"project":"B2"}', msg.id)
  for (const [kind, id] of Object.entries({
    account: 'gmail',
    purpose: 'analysis',
    contact: 'WANG@example.test',
    folder: 'inbox',
    project: 'B2',
    message: msg.id,
    service: 'standard'
  })) {
    grant({ preset: 'balanced', restrictions: [{ kind, id, level: 'local' }] })
    assert.throws(() => g.run(job), /POLICY/)
    if (kind !== 'service') assert.throws(() => g.run({ ...job, model: 'plus' }), /POLICY/)
  }
  grant({ restrictions: [] })
  assert.throws(() => g.run({ ...job, sources: [mail('变更付款资料')] }), /POLICY/)
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['device']
  )
})
