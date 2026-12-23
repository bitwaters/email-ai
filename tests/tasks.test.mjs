import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tasks, invoice, base, day } from './task-store.mjs'
import { rebuild } from '../src/worker/tasks/project.ts'
import { parseTime, reached } from '../src/worker/tasks/time.ts'
test('4.1c/e C01 同一分析形成三条，时间各归其位，重放与撤权', async (t) => {
  const { db, receive, calls, analyze } = tasks(t)
  const a = await receive(invoice)
  const all = () => rebuild(db, 'gmail')
  const list = all()
  assert.equal(list.length, 3)
  assert.equal(list.filter((v) => v.timeDetails.due).length, 1)
  assert.equal(
    list.find((v) => v.timeDetails.shipment).timeDetails.shipment.original,
    'mercredi prochain'
  )
  assert.ok(list.every((v) => v.evidence.length === 1 && invoice.includes(v.evidence[0].quote)))
  await analyze(a)
  assert.deepEqual(all(), list)
  assert.equal(calls.length, 1)
  assert.equal(db.prepare('SELECT COUNT(*) FROM todo_events').pluck().get(), 3)
  db.prepare(
    "UPDATE messages SET policy_json='{\u0022ai\u0022:\u0022deny\u0022}',revision=2 WHERE id=?"
  ).run(a.id)
  assert.deepEqual(all(), [])
})
test('4.1a–d C06、C13、C14 按线程更新，历史不激活，身份重判', async (t) => {
  const { db, receive } = tasks(t)
  const all = () => rebuild(db, 'gmail')
  await receive('500 pièces CIF Marseille，3 échantillons couleur', { subject: '询价', at: base - day })
  assert.equal(all().filter((v) => !v.history).length, 0)
  await receive('请你提供 500 件报价，2026-12-20 前', {
    subject: 'Re: 询价',
    inReplyTo: '<mail300@example.test>'
  })
  const active = all().filter((v) => !v.history)
  assert.equal(active.length, 1)
  assert.ok(reached(active[0].timeDetails.due, base, true))
  await receive('请各部门知悉')
  await receive('请你周四前提交名单', { subject: '名单' })
  await receive('名单改为下周一中午前', { subject: 'Re: 名单', inReplyTo: '<mail303@example.test>' })
  const roster = all().filter((v) => v.title === '提交名单')
  assert.equal(roster.length, 1)
  assert.equal(roster[0].evidence.length, 2)
  assert.match(roster[0].change, /周四前 → 下周一中午前/)
  await receive('请在 2026-12-23 15:00 Europe/Paris 前评审。周五上线计划。请在 12 月 24 日提交清单')
  const review = all().find((v) => v.title === '完成评审')
  assert.equal(review.dueAt, Date.UTC(2026, 11, 23, 14))
  assert.equal(all().find((v) => v.title === '提交清单').dueAt, undefined)
  assert.ok(!all().some((v) => v.title.includes('上线')))
  db.prepare("UPDATE accounts SET address='other@example.test' WHERE id='gmail'").run()
  assert.equal(all().length, 0)
})
test('4.1d 巴黎冬夏令时、重复及缺失时刻、日期不补零点', () => {
  for (const [month, hour] of [
    ['12', 22],
    ['07', 21]
  ]) {
    const w = parseTime('2026-' + month + '-23 15:00 Europe/Paris', base)
    assert.equal(w.zone, 'Europe/Paris')
    assert.equal(new Date(w.at + 8 * 3600000).getUTCHours(), hour)
  }
  for (const v of [
    '2026-10-25 02:30 Europe/Paris',
    '2026-03-29 02:30 Europe/Paris',
    '周五前',
    '下班前',
    '2026-12-22 09:00'
  ])
    assert.equal(parseTime(v, base).precision, 'ambiguous')
  const d = parseTime('12 月 24 日', base, 'Asia/Shanghai')
  assert.equal(d.localDate, '2026-12-24')
  assert.equal(d.at, undefined)
})
import { changeTask, createTask } from '../src/worker/tasks/manual.ts'
import { versionOf } from './outbox-store.mjs'
import { openCore } from './mail-store.mjs'
test('4.3c C01、C14 合并及拆分逐项绑定原件，事务回滚，只修改一项，重启后不串改', async (t) => {
  const { db, receive, vault, analyze } = tasks(t)
  const a = await receive(invoice)
  const b = await receive(
    '请在 2026-12-23 15:00 Europe/Paris 前评审。周五上线计划。请在 12 月 24 日提交清单。'
  )
  const all = () => rebuild(db, 'gmail')
  const ids = []
  for (const ref of [a, b]) {
    const pair = all()
      .filter((i) => i.evidence[0].source.id === ref.id)
      .slice(0, 2)
    const [merged] = changeTask(db, {
      todo: versionOf(pair[0]),
      action: 'merge',
      other: versionOf(pair[1])
    })
    const req = {
      todo: versionOf(merged),
      action: 'split',
      parts: pair.map((v, i) => ({ title: v.title, indices: [i] }))
    }
    assert.throws(
      () => changeTask(db, { ...req, parts: [req.parts[0], { title: '越界', indices: [9] }] }),
      /INPUT/
    )
    const split = changeTask(db, req)
    assert.equal(split.length, 2)
    assert.notEqual(split[0].id, split[1].id)
    for (const [i, w] of split.entries()) assert.deepEqual(w.evidence, pair[i].evidence)
    changeTask(db, {
      action: 'edit',
      todo: versionOf(split[1]),
      title: '人工修正',
      priority: 'important',
      due: '2027-01-01'
    })
    ids.push(...split.map((i) => i.id))
    await analyze(ref)
  }
  assert.equal(all().length, 5)
  db.close()
  const reopened = openCore({ ...vault, fresh: false })
  try {
    const result = rebuild(reopened, 'gmail')
    assert.equal(result.length, 5)
    ids.forEach((id, i) =>
      assert.equal(
        result.find((v) => v.id === id).timeDetails.due?.localDate,
        i % 2 ? '2027-01-01' : i === 2 ? '2026-12-23' : undefined
      )
    )
  } finally {
    reopened.close()
  }
})
