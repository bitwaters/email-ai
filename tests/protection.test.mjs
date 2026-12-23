import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture } from './write-store.mjs'
import { openCore } from './mail-store.mjs'
import { queue } from './outbox-store.mjs'
import { protect } from '../src/worker/storage/protect.ts'
import { recoverQueue } from '../src/worker/writing/resume.ts'

test('6.1a WAL 提交后，下一笔写入未提交时进程终止，保留发件证据和已存草稿', async (t) => {
  const c = fixture(t)
  await queue(c)
  c.db.close()
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
 import {openCore} from './tests/mail-store.mjs'
 import {readFileSync,writeSync} from 'node:fs'
 const db=openCore({dir:process.argv[1],key:readFileSync(0),fresh:false})
 db.exec("UPDATE outbox SET state='submitting'; BEGIN IMMEDIATE; UPDATE accounts SET revision=999;INSERT INTO settings VALUES('uncommitted',zeroblob(4096000),1)")
 writeSync(1,'pending-write')
 process.kill(process.pid,'SIGKILL')`,
      c.vault.dir
    ],
    { input: c.vault.key }
  )
  assert.ifError(result.error)
  assert.equal(result.stdout.toString(), 'pending-write', result.stderr.toString())
  // Windows TerminateProcess reports an exit code, POSIX reports a signal.
  if (process.platform === 'win32') {
    assert.equal(result.signal, null)
    assert.equal(result.status, 1)
    assert.equal(result.stderr.length, 0, result.stderr.toString())
  } else assert.equal(result.signal, 'SIGKILL', result.stderr.toString())
  const db = openCore({ ...c.vault, fresh: false })
  try {
    assert.equal(db.prepare('select revision from drafts').pluck().get(), 1)
    assert.equal(db.prepare('select count(*) from settings').pluck().get(), 0)
    assert.equal(db.prepare('select state from outbox').pluck().get(), 'submitting')
    recoverQueue(db)
    assert.equal(db.prepare('select state from outbox').pluck().get(), 'unknown')
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
  } finally {
    db.close()
  }
})
test('6.1a SQLite 空间上限真实触发 FULL 后保持只读，错误不能伪装为成功', async (t) => {
  const c = fixture(t)
  await queue(c)
  const { db } = c
  let stopped = 0
  protect(db, c.vault, () => stopped++)
  db.pragma('max_page_count=' + db.pragma('page_count', { simple: true }))
  assert.throws(() => db.prepare("INSERT INTO settings VALUES('full',zeroblob(8192000),1)").run(), {
    code: 'SQLITE_FULL'
  })
  assert.equal(stopped, 1)
  assert.throws(() => db.prepare('DELETE FROM drafts').run(), { code: 'SQLITE_READONLY' })
  assert.equal(db.prepare('select count(*) from drafts').pluck().get(), 1)
  assert.equal(db.prepare('select count(*) from outbox').pluck().get(), 1)
})
test('6.1a 核心库头部损坏，拒绝重开或重建，保留损坏副本', (t) => {
  const c = fixture(t)
  c.db.close()
  const path = join(c.vault.dir, 'core.db')
  const damaged = readFileSync(path)
  damaged[100] ^= 1
  writeFileSync(path, damaged)
  for (const fresh of [true, false]) assert.throws(() => openCore({ ...c.vault, fresh }))
  assert.deepEqual(readFileSync(path), damaged)
})

import { upgrade } from '../src/worker/storage/upgrade.ts'
import { readdirSync } from 'node:fs'
import { view, submit } from '../src/worker/writing/outbox.ts'
import { wire } from './outbox-store.mjs'
test('6.1b 两步试迁移，首步后中断，旧版重开复核发件和预算，保留独立旧快照', async (t) => {
  const c = fixture(t)
  const { item } = await queue(c)
  c.db.close()
  const v = { ...c.vault, fresh: false }
  const steps = [
    ...Array(15).fill(''),
    'CREATE TABLE stage17(id TEXT)',
    'ALTER TABLE stage17 ADD COLUMN ok INTEGER'
  ]
  await assert.rejects(
    upgrade(v, '', steps, (n) => {
      assert.equal(n, 17)
      throw Error('STOP')
    }),
    /STOP/
  )
  const point = join(
    v.dir,
    readdirSync(v.dir).find((x) => x.startsWith('upgrade-'))
  )
  const before = openCore({ ...v, dir: point, readonly: true })
  assert.equal(view(before, item).state, 'undo')
  before.close()
  const old = openCore(v)
  try {
    assert.equal(view(old, item).state, 'unknown')
    assert.equal(old.prepare('SELECT sum(1-disconnected) FROM accounts').pluck().get(), 0)
    assert.ok(old.prepare("SELECT 1 FROM settings WHERE key='budget-review'").get())
    assert.equal(old.prepare("SELECT 1 FROM sqlite_schema WHERE name='stage17'").get(), undefined)
    const server = wire()
    await submit(old, v, item, { transport: server.transport })
    assert.equal(server.sink.messages.length, 0)
  } finally {
    old.close()
  }
  const reached = []
  const current = await upgrade(v, '', steps, (n) => reached.push(n))
  assert.deepEqual(reached, [17, 18])
  assert.equal(current.pragma('user_version', { simple: true }), 18)
  assert.equal(view(current, item).state, 'unknown')
  current.close()
  assert.throws(() => openCore(v), /STORAGE/)
})
