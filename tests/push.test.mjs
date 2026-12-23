import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tasks, base, day } from './task-store.mjs'
import { board, preferences, configure } from '../src/worker/tasks/board.ts'
import { changeTask } from '../src/worker/tasks/manual.ts'
import { versionOf } from './outbox-store.mjs'
import { setPolicy } from '../src/worker/ai/access.ts'
import { localReceiver, pushService } from '../src/worker/tasks/push.ts'
import { day as localDay } from '../src/worker/tasks/time.ts'
const enable = (db, a = 'gmail', disclose = true) => configure(db, { ...preferences(db, a), disclose })
const target = (db, target = 'desk') => configure(db, { target })
const preview = (p, at = base) => p.preview(randomUUID(), localDay(at))
test('4.4f–i C17 默认关闭、取消零请求、逐源过滤混合事项、本机 HTTP 逐字节核对', async (t) => {
  const { db, receive } = tasks(t)
  const observed = []
  const receiver = localReceiver((...args) => observed.push(args))
  t.after(() => receiver.close())
  const p = pushService(db, receiver, () => base)
  const safe = await receive('请你复核数量 SAFE')
  await receive('请你提交清单 SECRET_ACCOUNT', { accountId: '163' })
  setPolicy(db, '163', { restrictions: [{ kind: 'account', id: '163', level: 'local' }] })
  const restricted = await receive('请你提交名单 SECRET_MESSAGE')
  db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run('{"ai":"local"}', restricted.id)
  await receive('请你复核数量 SECRET_FILE', {
    parts: [{ partId: '1', filename: 'SECRET_PART.txt', mime: 'text/plain', size: 20 }]
  })
  const second = await receive('请你评审 MIXED')
  for (const time of [base, base, base + 60000, base + day]) {
    assert.equal(board(db, time).target, 'disabled')
    await assert.rejects(preview(p, time), /POLICY/)
  }
  assert.deepEqual(observed, [])
  const current = board(db, base).items
  assert.equal(current.length, 5)
  const ref = (id) => versionOf(current.find((v) => v.evidence[0].source.id === id))
  changeTask(db, { action: 'merge', todo: ref(second.id), other: ref(restricted.id) })
  assert.equal(board(db, base).counts.pending, 4)
  target(db)
  await assert.rejects(preview(p), /POLICY/)
  enable(db)
  enable(db, '163')
  const v = await preview(p)
  assert.equal(v.counts.pending, 1)
  assert.doesNotMatch(JSON.stringify(v), /SECRET|SAFE|MIXED|提交|数量|example\.test/)
  assert.match(v.targetLabel, /^http:\/\/127\.0\.0\.1:\d+\/desk$/)
  assert.ok(p.cancel(v.previewId))
  await assert.rejects(p.send(v.previewId, true))
  assert.deepEqual(observed, [])
  const ok = await preview(p)
  await p.send(ok.previewId, true)
  assert.deepEqual(observed, [['/desk', ok.redactedContent]])
  await assert.rejects(p.send(ok.previewId, true))
  db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run('{"sensitive":true}', safe.id)
  await assert.rejects(preview(p))
  db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run('{"ai":"deny"}', restricted.id)
  const merged = board(db, base).items.find((v) => v.title.includes(' · '))
  assert.equal(merged.needsReview, true)
  changeTask(db, { action: 'confirm', todo: versionOf(merged) })
  await assert.rejects(preview(p))
  await assert.rejects(preview(p))
  assert.equal(observed.length, 1)
})
test('4.4j 预览、排队、重试分别复核权限、版本、原件、内容和目标，变更即停', async (t) => {
  const { db, receive } = tasks(t)
  const ref = await receive('请你复核数量')
  let time = base,
    attempts = 0
  const p = pushService(
    db,
    {
      address: async () => 'local',
      send: async () => {
        attempts++
        enable(db, 'gmail', false)
        return 503
      }
    },
    () => time
  )
  enable(db)
  target(db)
  const edit = () =>
    changeTask(db, {
      action: 'edit',
      todo: versionOf(board(db, time).items[0]),
      title: '已改',
      priority: 'urgent'
    })
  for (const change of [
    () => (time += 61000),
    () => {
      target(db, 'phone')
      target(db)
    },
    edit,
    () => enable(db),
    () => setPolicy(db, 'gmail', { model: 'device-b' }),
    () => db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run('{"sensitive":true}', ref.id),
    () => db.prepare("UPDATE accounts SET disconnected=1 WHERE id='gmail'").run(),
    () => target(db, 'disabled')
  ]) {
    const v = await preview(p, time)
    const pending = p.send(v.previewId, true)
    change()
    await assert.rejects(pending, /POLICY/)
    assert.equal(attempts, 0)
    db.prepare("UPDATE accounts SET disconnected=0 WHERE id='gmail'").run()
    db.prepare("UPDATE messages SET policy_json='{}' WHERE id=?").run(ref.id)
    target(db)
  }
  await assert.rejects(p.send((await preview(p, time)).previewId, false))
  assert.equal(attempts, 0)
  await assert.rejects(p.send((await preview(p, time)).previewId, true))
  assert.equal(attempts, 1)
})
test('4.4k 模拟超时与拒绝不改投，晨报、收发和手改独立', async (t) => {
  const { db, receive, sent } = tasks(t)
  await receive('请复核数量')
  enable(db)
  target(db)
  const calls = []
  for (const result of [403, 0]) {
    const p = pushService(
      db,
      {
        address: async () => 'local',
        send: async (url) => {
          calls.push(url)
          if (!result) throw Error('timeout')
          return result
        }
      },
      () => base
    )
    await assert.rejects(p.send((await preview(p)).previewId, true), /NETWORK/)
  }
  assert.deepEqual(calls, ['local/desk', 'local/desk'])
  changeTask(db, { action: 'complete', todo: versionOf(board(db, base).items[0]) })
  await receive('请你提交名单')
  sent('我会提供技术文件。')
  assert.equal(board(db, base).counts.pending, 2)
})
