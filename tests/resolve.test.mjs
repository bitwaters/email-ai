import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tasks, invoice } from './task-store.mjs'
import { changeTask, createTask } from '../src/worker/tasks/manual.ts'
import { versionOf } from './outbox-store.mjs'
import { rebuild } from '../src/worker/tasks/project.ts'
test('4.3a/c/d C01–03 只答折扣、承诺、错人、缺附件、手机提交、原件失效与恢复', async (t) => {
  const { db, receive, sent, analyze } = tasks(t)
  const ref = await receive(invoice)
  const all = () => rebuild(db, 'gmail')
  const done = () => all().filter((v) => v.status === 'done')
  assert.equal(done().length, 0)
  sent('8% 按含税总额计算')
  assert.equal(done().length, 1)
  assert.match(done()[0].reason, /含税/)
  sent('明天发修正版，200 箱仍按下周三发出')
  assert.equal(done().length, 2)
  assert.equal(all().length, 3)
  const parts = [{ partId: '1', filename: '修正版-2026-0412.pdf', mime: 'application/pdf', size: 1000 }]
  sent('修正版请查收', 'else@example.test', { parts })
  sent('修正版请查收')
  sent('修正版请查收', undefined, { parts: [{ ...parts[0], filename: '修正版-2026-9999.pdf' }] })
  assert.equal(done().length, 2)
  const delivery = sent('修正版请查收', undefined, { parts })
  assert.equal(done().length, 3)
  const v = done().find((v) => v.title.includes('修正'))
  assert.ok(v.automatic && v.evidence.some((e) => e.kind === 'attachment'))
  changeTask(db, { todo: versionOf(v), action: 'restore' })
  await analyze(ref)
  assert.equal(done().length, 2)
  const manual = createTask(db, { accountId: 'gmail', title: '线下核对' })
  const [later] = changeTask(db, { todo: versionOf(manual), action: 'snooze', date: '2027-01-01' })
  changeTask(db, { todo: versionOf(later), action: 'complete' })
  assert.equal(all().find((i) => i.id === manual.id).status, 'done')
  db.prepare("UPDATE messages SET content_state='removed' WHERE id=?").run(delivery.id)
  assert.ok(
    !all()
      .find((i) => i.id === v.id)
      .evidence.some((e) => e.source.id === delivery.id)
  )
})
test('4.3b/d C10、C12 R4 收件、意见承诺、R5 与审批原件撤权，复杂事项手动确认', async (t) => {
  const { db, receive, sent } = tasks(t)
  const all = () => rebuild(db, 'gmail')
  const review = () => all().find((v) => v.title === '反馈复核意见')
  await receive('B2 地下室 R4 仅供复核，尚未获准施工，继续按 R3 施工。\n请确认收到 R4。请验收。')
  sent('已收到 R4，周五前反馈复核意见。')
  assert.equal(all().filter((v) => v.status === 'done').length, 1)
  assert.equal(review().commitment, true)
  await receive('B2 的 R5 请查收。')
  assert.match(review().change, /未见正式批准/)
  const approved = await receive('明确批准 B2 的 R3 施工。', { from: 'approved@example.test' })
  assert.doesNotMatch(review().change, /原件明确批准/)
  db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run(
    '{"verifiedApprover":true}',
    approved.id
  )
  assert.match(review().change, /原件明确批准/)
  db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run(
    '{"verifiedApprover":true,"ai":"deny"}',
    approved.id
  )
  assert.match(review().change, /未见正式批准/)
  assert.ok(!review().evidence.some((e) => e.source.id === approved.id))
  await receive('待业主确认后执行，预计周五完成。请审批。请整改。')
  sent('已批准，保证周五完工。验收通过。')
  assert.equal(all().filter((v) => v.risk && v.status === 'pending').length, 3)
})
test('4.3d C05、C06 缺签章发票、仅答复色卡，历史已答复不激活', async (t) => {
  const { db, receive, sent } = tasks(t)
  const all = () => rebuild(db, 'gmail')
  await receive('AWB 8829104 Please provide EORI and signed invoice within 48 hours.')
  sent('已核实渠道，EORI: FR0000000')
  await receive('500 pièces CIF Marseille，3 échantillons couleur')
  sent('色卡可以下周寄出')
  assert.deepEqual(
    all()
      .filter((v) => v.status === 'pending')
      .map((v) => v.title)
      .sort(),
    ['提交签章发票', '提供 500 件报价'].sort()
  )
})
