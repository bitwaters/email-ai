import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mailStore, openCore } from './mail-store.mjs'
import { accountReader } from '../src/worker/mail/runner.ts'
import { synchronizer, SyncFault } from '../src/worker/mail/sync.ts'
import { historySource, target, count, cutoff } from './history-source.mjs'

test('1.3a 十万封历史中途硬退出，重开加密库从最后一次整页提交处继续', { timeout: 600000 }, async (t) => {
  const { db, vault } = mailStore(t)
  db.close()
  const options = { ...vault, fresh: false }
  const child = fork(new URL('./history-writer.mjs', import.meta.url), [], { serialization: 'advanced' })
  const exited = once(child, 'exit')
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  })
  const waiting = Promise.race([once(child, 'message'), exited])
  child.send(options)
  const [event] = await waiting
  assert.equal(event, 'uncommitted')
  assert.ok(child.kill('SIGKILL'))
  await exited
  const reopened = openCore(options)
  try {
    const sync = synchronizer(reopened)
    const state = sync.status(target.accountId, target.folderId)
    assert.equal(state.complete, false)
    assert.equal(JSON.parse(state.after).resumeUid, cutoff)
    assert.equal(reopened.prepare('SELECT count(*) FROM messages').pluck().get(), cutoff)
    const source = historySource()
    const peek = source.peek
    let disconnected = false
    let slept = false
    const pauses = []
    source.peek = async (ids) => {
      if (ids[0] === 20001 && !disconnected) {
        disconnected = true
        throw new SyncFault('PROXY')
      }
      if (ids[0] === 50001 && !slept) {
        slept = true
        reader.suspend()
      }
      return peek(ids)
    }
    const reader = accountReader(
      (signal) => sync.imap(target, source, { signal }),
      async (ms) => {
        pauses.push(ms)
      }
    )
    assert.equal((await reader.start()).state, 'suspended')
    assert.equal(JSON.parse(sync.status(target.accountId, target.folderId).after).resumeUid, 50000)
    assert.equal((await reader.wake()).state, 'completed')
    assert.equal(pauses.length, 1)
    assert.deepEqual(source.starts, [cutoff, 20000, 50000])
    assert.equal(sync.status(target.accountId, target.folderId).failed, 0)
    assert.equal(reopened.pragma('integrity_check', { simple: true }), 'ok')
    for (const table of ['messages', 'current_locations', 'index_changes', 'received_messages'])
      assert.equal(
        reopened
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
        count,
        table
      )
    assert.equal(
      reopened
        .prepare(
          `SELECT count(*) FROM current_locations l JOIN messages m
     ON l.account_id=m.account_id AND l.message_id=m.id WHERE m.provider_key<>'gmail:'||l.remote_id
      OR m.plain<>'模拟正文 '||l.remote_id`
        )
        .pluck()
        .get(),
      0
    )
    assert.deepEqual(reopened.pragma('foreign_key_check'), [])
    t.diagnostic(
      '强退时已写入 12620，完整提交 12500，重启首个 UID 12501，断代理和休眠后分别从 20001、50001 继续，最终 100000 条，错配 0。'
    )
  } finally {
    reopened.close()
  }
})
