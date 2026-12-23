import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './write-store.mjs'
import { tasks, base, day } from './task-store.mjs'
import { queue, deliver, wire, versionOf } from './outbox-store.mjs'
import { row } from '../src/worker/writing/outbox.ts'
import { agreedReminder, suggestedFollowup, reminderDate } from '../src/shared/reminder.ts'
import { rebuild } from '../src/worker/tasks/project.ts'
import { board } from '../src/worker/tasks/board.ts'
import { reached } from '../src/worker/tasks/time.ts'
import { changeTask } from '../src/worker/tasks/manual.ts'
test('4.4a/b 预选可取消，确认发出才启动，休假与无关回复不清提醒，延后、跨天和有效回复', async (t) => {
  const body = '请确认明天能否提供资料？'
  assert.ok(suggestedFollowup(body))
  assert.equal(
    new Date(
      agreedReminder('按约定，请回复，时间为 2026-12-24 15:00+01:00。', new Date(base))
    ).getTime(),
    Date.UTC(2026, 11, 24, 14)
  )
  assert.equal(agreedReminder('约定发货时间 2026-12-24 15:00+01:00。', new Date(base)), undefined)
  assert.ok(!suggestedFollowup('谢谢。\n> ' + body))
  assert.equal(reminderDate(0, new Date(2026, 11, 18, 12)), '2026-12-21T09:00')
  for (const enabled of [false, true]) {
    const c = fixture(t),
      { db, d } = c
    const { receive, put, analyze } = tasks(t, c)
    d.editor.doc.content[0].content[0].text = body
    const { item } = await queue(c, d, enabled ? { followupAt: base + day } : {}, () => base - 60000)
    const all = () => rebuild(db, 'gmail')
    assert.deepEqual(all(), [])
    const server = wire()
    await deliver(c, item, server, base - 30000)
    assert.equal(all().length, +enabled)
    if (!enabled) continue
    const v = all()[0],
      w = v.timeDetails.followup
    assert.equal(v.status, 'waiting')
    assert.ok(!reached(w, base + day - 1) && reached(w, base + day))
    const opts = { from: 'wang@example.test', inReplyTo: row(db, item).message_id_header }
    const away = put('自动回复，我在休假，见附件。', opts)
    await assert.rejects(analyze(away))
    await receive('可以提供资料', { from: opts.from })
    assert.deepEqual(all()[0], v)
    changeTask(db, { action: 'snooze', todo: versionOf(v), date: '2026-12-24' })
    assert.equal(all()[0].timeDetails.followup.at, w.at)
    assert.equal(board(db, base + day).counts.follow, 0)
    assert.equal(board(db, base + 4 * day).counts.follow, 1)
    await receive('确认可以提供资料。', opts)
    assert.equal(all()[0].status, 'pending')
    assert.equal(all()[0].timeDetails.followup, undefined)
    assert.equal(board(db, base + 4 * day).counts.follow, 0)
    assert.equal(server.sink.messages.length, 1)
  }
})
