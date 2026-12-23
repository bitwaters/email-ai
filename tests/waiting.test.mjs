import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tasks } from './task-store.mjs'
import { rebuild } from '../src/worker/tasks/project.ts'
import { versionOf } from './outbox-store.mjs'
import { changeTask } from '../src/worker/tasks/manual.ts'
test('4.3d C04 王敏询问、客户休假、实质答复、告知、独立到账核对', async (t) => {
  const { db, receive, put, sent, analyze } = tasks(t)
  const wang = 'wang@example.test'
  const all = () => rebuild(db, 'gmail')
  const item = () => all().find((v) => !v.risk)
  await receive('请联系客户确认预计付款日。', { from: wang })
  assert.equal(item().status, 'pending')
  sent('客户尚未确认', wang)
  assert.equal(item().status, 'pending')
  sent('请问预计付款日期？')
  assert.equal(item().status, 'waiting')
  const prev = item()
  const away = put('休假中，12月24日恢复办公。', { subject: '自动回复' })
  await assert.rejects(analyze(away), /POLICY/)
  await receive('还没确认，稍后反馈。')
  assert.deepEqual(item(), prev)
  await receive('预计于 12月25日 付款。')
  assert.equal(item().status, 'pending')
  assert.equal(item().person, wang)
  sent('预计于 12月26日 付款。', wang)
  assert.equal(item().status, 'pending')
  sent('客户预计于 12月25日 付款。', wang)
  assert.equal(item().status, 'done')
  assert.equal(all().length, 1)
  await receive('请核对实际到账。', { from: wang })
  sent('款已到账', wang)
  const cash = all().find((v) => v.risk)
  assert.equal(cash.status, 'pending')
  changeTask(db, { todo: versionOf(cash), action: 'complete' })
  assert.ok(all().every((i) => i.status === 'done'))
})
