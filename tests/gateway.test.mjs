import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailStore } from './mail-store.mjs'
import { gateway, role } from '../src/worker/ai/gateway.ts'
const payload = { kind: 'analysis', title: '复核', items: [], bullets: [] }
const job = {
  task: 'analysis',
  accountId: 'gmail',
  mode: 'manual',
  sources: [{ id: 'notice', revision: 1 }]
}
const resolve = (j) => ({
  model: {
    id: role(j.task),
    price: { version: '1', input: 0, output: 0 },
    version: '1',
    text: true,
    structured: true,
    image: false,
    usage: true,
    files: false,
    local: true,
    maxBytes: 1024,
    maxOutput: 80
  },
  input: {
    task: j.task,
    blocks: [{ blockId: 'b1', text: '请检查 R3' }],
    structured: true,
    maxOutput: 80
  },
  stamp: 1,
  priority: 1
})
test('T3-01 角色、声明、同一意图合并、缓存、版本边界和严格响应', async (t) => {
  const { db } = mailStore(t)
  const calls = []
  let candidate = payload
  const engine = gateway(db, resolve, async (...args) => {
    calls.push(args)
    return { candidate }
  })
  const a = engine.run(job)
  assert.equal(a.id, engine.run(job).id)
  assert.deepEqual(await a.result, payload)
  await engine.run(job).result
  const cached = engine.run(job)
  cached.cancel()
  await assert.rejects(cached.result, /CANCELLED/)
  assert.equal(calls.length, 1)
  assert.deepEqual(Object.keys(calls[0][1]).sort(), ['blocks', 'maxOutput', 'structured', 'task'])
  assert.equal(calls[0][0], 'daily')
  assert.throws(() => engine.run({ ...job, task: 'vision' }), /UNSUPPORTED/)
  assert.throws(() => engine.run({ ...job, task: 'vector' }), /UNSUPPORTED/)
  candidate = { kind: 'translation', pairs: [{ blockId: 'b1', translated: 'Check R3' }] }
  await engine.run({ ...job, task: 'translation' }).result
  assert.equal(calls.at(-1)[0], 'translate')
  await assert.rejects(engine.run({ ...job, task: 'writing' }).result, /OUTPUT/)
  assert.equal(calls.at(-1)[0], 'enhanced')
  await assert.rejects(
    engine.run({ ...job, task: 'analysis', sources: [{ id: 'notice', revision: 2 }] }).result,
    /OUTPUT/
  )
  assert.equal(calls.length, 4)
  assert.equal(db.prepare('select count(*) from ai_results').pluck().get(), 2)
})
test('T3-01 排队和执行期间取消，迟到输出无效', async (t) => {
  const { db } = mailStore(t)
  const hold = Promise.withResolvers()
  const engine = gateway(db, resolve, () => hold.promise)
  const a = engine.run(job),
    b = engine.run({ ...job, intent: 'fresh' })
  await new Promise((r) => setImmediate(r))
  const settled = Promise.all([
    assert.rejects(a.result, /CANCELLED/),
    assert.rejects(b.result, /CANCELLED/)
  ])
  engine.cancelAll()
  hold.resolve({ candidate: payload })
  await settled
  assert.equal(db.prepare('select sum(attempts) from ai_jobs').pluck().get(), 1)
  assert.equal(db.prepare('select count(*) from ai_results').pluck().get(), 0)
})
