import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { aiStore, candidate } from './ai-store.mjs'
import { prepare } from '../src/worker/ai/policy.ts'
import { gateway } from '../src/worker/ai/gateway.ts'
import {
  reserve,
  estimate,
  saveLimits,
  totals,
  NotSubmitted,
  begin,
  settle,
  recoverBilling
} from '../src/worker/ai/budget.ts'
import { removalService } from '../src/worker/mail/removal.ts'
const tick = () => new Promise((r) => setImmediate(r))
test('3.1b C18 并发预留、单次、日、月、分批初始化、手动保留和未知价格', async (t) => {
  const { db, job, engine, grant, now, calls, mail } = aiStore(t)
  grant({ automatic: true, initial: true })
  const p = prepare(db, job, now),
    max = estimate(p)
  const hold = Promise.withResolvers()
  const g = engine(() => hold.promise)
  saveLimits(db, { day: max })
  const a = g.run(job)
  await assert.rejects(g.run({ ...job, intent: 'second' }).result, /BUDGET/)
  assert.equal(totals(db).day, max)
  hold.resolve({ candidate, usage: { input: 20, output: 5 } })
  await a.result
  assert.equal(totals(db).day, 300)
  for (const [k, mode] of [
    ['day', 'manual'],
    ['month', 'manual'],
    ['single', 'manual'],
    ['initial', 'initial'],
    ['reserve', 'automatic']
  ]) {
    saveLimits(db, k === 'reserve' ? { day: max + 300, manualReserve: 1 } : { [k]: max - 1 })
    await assert.rejects(g.run({ ...job, mode, intent: k }).result, /BUDGET/)
  }
  saveLimits(db, { initial: max })
  await assert.rejects(
    g.run({ ...job, mode: 'initial', sources: [...job.sources, mail('请复核 200 箱')] }).result,
    /BUDGET/
  )
  const unknown = gateway(
    db,
    () => ({ ...p, model: { ...p.model, price: undefined } }),
    () => assert.fail()
  )
  await assert.rejects(unknown.run({ ...job, intent: 'unknown' }).result, /BUDGET/)
  assert.equal(calls.length, 1)
  saveLimits(db, { day: max + 300, manualReserve: max })
  await g.run({ ...job, intent: 'manual' }).result
  assert.equal(calls.length, 2)
  assert.deepEqual(totals(db), { day: 600, month: 600 })
  t.diagnostic(JSON.stringify({ max, actual: 300, day: 600, calls: calls.length }))
})
test('3.1b/c 限流最多三次、超时未知不重试、拒绝异常输出、账务无正文', async (t) => {
  const { db, job, engine, grant, calls } = aiStore(t)
  grant()
  const invoke = async (fn, code) => {
    const g = engine(fn, 25)
    await assert.rejects(g.run({ ...job, intent: String(code) }).result, code)
  }
  await invoke(async () => {
    throw new NotSubmitted('RATE', 20)
  }, /RATE/)
  assert.equal(calls.length, 3)
  assert.equal(totals(db).day, 0)
  await invoke(() => new Promise(() => {}), /TIMEOUT/)
  assert.equal(calls.length, 4)
  assert.throws(() => engine().run({ ...job, intent: String(/TIMEOUT/) }), /NEEDS_REVIEW/)
  assert.ok(totals(db).day > 0)
  await invoke(
    async () => ({ candidate: { ...candidate, send: '请复核 R3' }, usage: { input: 3, output: 2 } }),
    /OUTPUT/
  )
  assert.equal(calls.length, 5)
  const hold = Promise.withResolvers()
  const w = engine(() => hold.promise).run(job)
  await tick()
  w.cancel()
  await assert.rejects(w.result, /CANCELLED/)
  const rows = db
    .prepare(
      'SELECT state,cost_micro,kind,model,pricing_json,data_classes_json,reserved_micro FROM ai_usage'
    )
    .all()
  assert.deepEqual(
    rows.map((r) => r.cost_micro),
    [0, 0, 0, null, 70, null]
  )
  assert.ok(rows.every((r) => r.kind === 'analysis' && r.model === 'standard' && r.reserved_micro > 0))
  assert.doesNotMatch(
    JSON.stringify([rows, db.prepare('SELECT * FROM ai_jobs').all()]),
    /请复核|R3|send/
  )
  t.diagnostic(JSON.stringify(rows.map((r) => [r.state, r.cost_micro, r.reserved_micro])))
})
test('3.1d C18 清除前停止、回滚、已用与未知费用匿名结转，重加不释放额度', async (t) => {
  const { db, grant, job, now } = aiStore(t)
  grant()
  const p = prepare(db, job, now),
    max = estimate(p)
  const charge = () => reserve(db, randomUUID(), job, p)
  const used = charge(),
    unknown = charge()
  charge()
  begin(db, used)
  settle(db, used, 'used', { input: 10, output: 3 })
  begin(db, unknown)
  const svc = removalService(db, {
    disconnect: async () => {},
    cleanup: async () => {},
    purge: () => {}
  })
  const purge = () => svc.remove({ ...svc.inspect('gmail').value, action: 'purgeLocal' })
  assert.equal((await purge()).error.code, 'POLICY')
  settle(db, unknown, 'unknown')
  assert.equal(svc.inspect('gmail').value.pendingCharges, 1)
  db.exec("CREATE TRIGGER interrupt AFTER DELETE ON accounts BEGIN SELECT RAISE(ABORT,'simulated'); END")
  assert.equal((await purge()).error.code, 'STORAGE')
  assert.equal(totals(db).day, 160 + 2 * max)
  assert.equal(db.prepare('select count(*) from budget_carry').pluck().get(), 0)
  db.exec('DROP TRIGGER interrupt')
  assert.equal((await purge()).ok, true)
  assert.deepEqual(totals(db), { day: 160 + max, month: 160 + max })
  assert.equal(db.prepare('select count(*) from ai_usage').pluck().get(), 0)
  db.prepare(
    "INSERT INTO accounts(id,address,provider,protocol,connection_json,created_at) VALUES('again','gmail@example.test','gmail','imap_smtp','{}',0)"
  ).run()
  await svc.resume()
  saveLimits(db, { day: 160 + max })
  assert.throws(() => reserve(db, randomUUID(), { ...job, accountId: 'again' }, p), /BUDGET/)
  assert.equal(totals(db).day, 160 + max)
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM budget_carry').all()), /gmail|R3/)
  t.diagnostic(JSON.stringify({ settled: 160, unknown: max, released: max, after: totals(db) }))
})
test('进程退出与旧快照冻结，未调用的预留释放，未知调用保留', (t) => {
  const { db, job, grant, now } = aiStore(t)
  grant()
  const p = prepare(db, job, now)
  reserve(db, 'a', job, p)
  begin(db, reserve(db, 'b', job, p))
  recoverBilling(db, true)
  recoverBilling(db, true)
  assert.equal(totals(db).day, estimate(p))
  assert.throws(() => reserve(db, 'c', job, p), /BUDGET/)
})

test('强退中断本机零费调用，重启只在用户重新请求时生成，计费调用保持待核对', async (t) => {
  const { db, job, grant, now, engine, calls } = aiStore(t)
  grant()
  const local = { ...job, model: 'device' }
  const g = engine(() => new Promise(() => {}))
  const entry = g.run(local)
  const caught = entry.result.catch(() => {})
  await tick()
  const state = () => db.prepare("SELECT state FROM ai_usage WHERE provider='local'").pluck().get()
  assert.equal(state(), 'calling')
  const paid = reserve(db, 'paid', job, prepare(db, job, now))
  begin(db, paid)
  recoverBilling(db)
  entry.cancel()
  await caught
  assert.equal(calls.length, 1)
  assert.equal(db.prepare('SELECT state FROM ai_usage WHERE id=?').pluck().get(paid), 'unknown')
  assert.equal(state(), 'settled')
  assert.equal((await engine().run(local).result).title, candidate.title)
  assert.equal(calls.length, 2)
})
