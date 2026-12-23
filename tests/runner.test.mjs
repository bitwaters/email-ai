import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailStore, sample } from './mail-store.mjs'
import { synchronizer, SyncFault } from '../src/worker/mail/sync.ts'
import { accountReader } from '../src/worker/mail/runner.ts'

test('1.3b/c 代理断开和限流有限退避，授权失效立即停，另一账号仍推进', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const waits = []
  const fakeWait = async (ms) => {
    waits.push(ms)
    t.mock.timers.tick(ms)
  }
  let calls = 0
  const lost = accountReader(async () => {
    calls++
    throw new SyncFault('PROXY')
  }, fakeWait)
  const limited = accountReader(async () => {
    if (waits.length === 0) throw new SyncFault('THROTTLED', 9000)
    return { complete: true }
  }, fakeWait)
  assert.equal((await limited.start()).state, 'completed')
  assert.deepEqual(waits, [9000])
  waits.length = 0
  let denied = 0
  const auth = accountReader(async () => {
    if (++denied === 1) throw new SyncFault('AUTH')
    return { complete: true }
  }, fakeWait)
  const healthy = accountReader(async () => ({ complete: true }))
  const operation = lost.start()
  assert.equal(lost.start(), operation)
  assert.equal((await healthy.start()).state, 'completed')
  const failure = await operation
  assert.equal(failure.state, 'proxy')
  assert.match(failure.reason, /未尝试直连/)
  assert.equal(failure.retryAt, undefined)
  assert.deepEqual(waits, [1000, 4000, 16000])
  assert.equal(calls, 4)
  assert.equal((await auth.start()).state, 'auth')
  assert.match(auth.status().reason, /重新授权/)
  await auth.start()
  auth.suspend()
  await auth.wake()
  assert.equal(denied, 1)
  assert.equal((await auth.reauthorized()).state, 'completed')
  assert.equal(denied, 2)
})

test('1.3b 休眠时废弃旧响应，唤醒从已提交 UID 继续，独立账号可写入', async (t) => {
  const { db } = mailStore(t)
  const sync = synchronizer(db)
  const target = { accountId: '163', folderId: 'inbox' }
  const other = { accountId: 'gmail', folderId: 'inbox' }
  const generation = '92'
  const starts = []
  const held = Promise.withResolvers()
  const release = Promise.withResolvers()
  const source = {
    async examine() {
      return { uidValidity: generation, features: [] }
    },
    async list({ afterUid }) {
      starts.push(afterUid)
      return {
        generation,
        complete: true,
        uids: Array.from({ length: 260 - afterUid }, (_, i) => afterUid + i + 1)
      }
    },
    async peek(ids) {
      if (ids[0] === 251 && starts.length === 1) {
        held.resolve()
        await release.promise
      }
      return {
        generation,
        items: ids.map((id) => ({ remoteId: String(id), data: { ...sample, text: '内容' + id } }))
      }
    }
  }
  const reader = accountReader((signal) => sync.imap(target, source, { signal }))
  const started = reader.start()
  await held.promise
  reader.suspend()
  const next = await sync.imap(other, {
    ...source,
    list: async () => ({ generation, complete: true, uids: [1] })
  })
  assert.equal(next.complete, true)
  release.resolve()
  assert.equal((await started).state, 'suspended')
  assert.equal(db.prepare("SELECT count(*) FROM messages WHERE account_id='163'").pluck().get(), 250)
  assert.equal((await reader.wake()).state, 'completed')
  assert.deepEqual(starts, [0, 250])
  assert.equal(db.prepare("SELECT count(*) FROM messages WHERE account_id='163'").pluck().get(), 260)
})
