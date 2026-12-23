import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tasks, invoice, base, day } from './task-store.mjs'
import { assigned, personal } from '../src/worker/tasks/candidates.ts'
test('T4-01 C01、C07、C08、C13 同次分析、称呼、抄送、委托、历史、原文与版本', async (t) => {
  const { db, receive, analyze, calls } = tasks(t)
  const take = (ref) => {
    const row = db
      .prepare(
        'SELECT * FROM todo_inputs i JOIN messages m ON m.account_id=i.account_id AND m.id=i.message_id WHERE m.id=?'
      )
      .get(ref.id)
    return JSON.parse(row.candidates_json)
      .map((item) => assigned(row, personal(db, ref.accountId), item))
      .filter(Boolean)
  }
  const a = await receive(invoice)
  await analyze(a)
  assert.equal(calls.length, 1)
  assert.equal(take(a).length, 3)
  assert.equal(db.prepare('SELECT count(*) FROM todo_inputs').pluck().get(), 1)
  const cc = { to: ['manager@example.test'], cc: ['alt-gmail@example.test'] }
  assert.equal(take(await receive('杨工，请复核数量', cc))[0].review, false)
  for (const body of [
    '抄送知悉',
    '王工，请复核数量',
    '请各部门知悉',
    'USD 29.00 has been charged. No action required.',
    '收到\n> 请复核数量',
    '请委托王工负责提交名单'
  ]) {
    assert.deepEqual(take(await receive(body)), [], body)
  }
  assert.deepEqual(take(await receive('请复核数量', cc)), [])
  assert.equal(take(await receive('请你周四前提交名单', { at: base - day }))[0].history, true)
  assert.equal(take(await receive('如果有空，能否请你复核数量'))[0].review, true)
  assert.equal(
    take(await receive('请代为提交名单', { to: ['alt-gmail@example.test'] }))[0].owner,
    'gmail@example.test'
  )
  db.prepare('UPDATE messages SET revision=2 WHERE id=?').run(a.id)
  await assert.rejects(analyze(a))
})
