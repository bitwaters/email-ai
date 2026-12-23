import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { tasks, base, day, invoice } from './task-store.mjs'
import { fixture } from './write-store.mjs'
import { daily } from '../src/worker/storage/daily.ts'
import { openCore } from './mail-store.mjs'
import { queue, wire, deliver, versionOf } from './outbox-store.mjs'
import { changeTask } from '../src/worker/tasks/manual.ts'
import { board } from '../src/worker/tasks/board.ts'
test('4.4e、2.5 互不共享人工纠正，恢复同一快照、重放同一提醒，子进程无网络和催办', async (t) => {
  const c = fixture(t),
    { db, vault, d } = c
  const first = tasks(t, c),
    second = tasks(t)
  for (const x of [first, second]) await x.receive(invoice)
  const snapshot = (store) => board(store, base + day * 3)
  const root = { dir: join(vault.dir, 'archive'), key: randomBytes(32), fresh: false }
  const target = { dir: join(vault.dir, 'restored'), key: randomBytes(32), fresh: false }
  const b = daily(db, vault, root)
  const initial = snapshot(db).items.find((v) => v.title.includes('含税'))
  const start = await b.due(base)
  const [edited] = changeTask(db, {
    todo: versionOf(initial),
    action: 'edit',
    title: '人工核定发票',
    priority: 'urgent',
    due: '2026-12-31'
  })
  changeTask(db, { todo: versionOf(edited), action: 'snooze', date: '2026-12-30' })
  assert.equal(snapshot(second.db).items.length, 3)
  assert.ok(
    !snapshot(second.db).items.some(
      (i) => i.manual || i.title === '人工核定发票' || i.timeDetails.snoozed
    )
  )
  const middle = await b.due(base + day)
  d.editor.doc.content[0].content[0].text = '请确认是否可以提供资料？'
  const { item } = await queue(c, d, { followupAt: base + day * 2 }, () => base + 60000)
  const server = wire()
  await deliver(c, item, server, base + 90000)
  const expected = snapshot(db)
  assert.equal(expected.counts.follow, 1)
  const last = await b.due(base + day * 2)
  for (const point of [start, middle, last]) assert.equal((await b.verify(point.id)).id, point.id)
  changeTask(db, {
    todo: versionOf(expected.items.find((v) => v.status === 'waiting')),
    action: 'complete'
  })
  assert.equal(snapshot(db).counts.follow, 0)
  const child = spawnSync(process.execPath, ['tests/restore-child.mjs', root.dir, last.id, target.dir], {
    input: Buffer.concat([root.key, target.key])
  })
  assert.equal(child.status, 0, child.stderr.toString())
  assert.equal(JSON.parse(child.stdout).calls, 0)
  const copy = openCore(target)
  try {
    assert.equal(snapshot(copy).items.length, 0)
    copy.prepare("UPDATE accounts SET disconnected=0 WHERE id='gmail'").run()
    const count = () => copy.prepare('SELECT COUNT(*) FROM todo_events').pluck().get()
    const events = count()
    for (let n = 0; n < 3; n++) {
      const restored = snapshot(copy)
      assert.deepEqual(restored.items, expected.items)
      assert.equal(restored.counts.follow, 1)
      assert.equal(count(), events)
      assert.equal(copy.prepare('SELECT count(*) FROM outbox').pluck().get(), 1)
      assert.equal(copy.prepare("SELECT count(*) FROM outbox WHERE state='accepted'").pluck().get(), 1)
    }
    assert.equal(server.sink.messages.length, 1)
  } finally {
    copy.close()
  }
})
