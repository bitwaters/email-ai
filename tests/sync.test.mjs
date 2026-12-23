import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailStore, sample } from './mail-store.mjs'
import { synchronizer, SyncFault, pollInterval } from '../src/worker/mail/sync.ts'

const imap = { accountId: '163', folderId: 'inbox' }
const graph = { accountId: 'graph', folderId: 'inbox' }
const graphPage = (id, deltaLink) => ({
  expected: [id],
  items: [{ remoteId: id, data: { ...sample, immutableId: id } }],
  deltaLink
})
const current = (db) =>
  db.prepare('SELECT generation,remote_id,message_id FROM current_locations ORDER BY 1,2').raw().all()
const flags = (db) =>
  db
    .prepare("SELECT json_extract(flags_json,'$.seen') FROM current_locations WHERE remote_id='5'")
    .pluck()
    .get()
test('IMAP 增量、能力降级、周期全量核对、UIDVALIDITY 变化时冻结旧映射', async (t) => {
  const { db } = mailStore(t)
  const sync = synchronizer(db)
  let generation = '12'
  let capabilities = ['CONDSTORE']
  let seen = false
  const requests = []
  const source = {
    async examine() {
      return { uidValidity: generation, features: capabilities, highestModseq: '18446744073709551555' }
    },
    async list(request) {
      requests.push({ ...request })
      if (request.changedSince) throw new SyncFault('NO_CONDSTORE')
      return { generation, complete: true, uids: [5].filter((id) => id > request.afterUid) }
    },
    async peek(ids) {
      return {
        generation,
        items: ids.map((id) => ({ remoteId: String(id), data: { ...sample, seen, text: generation } }))
      }
    }
  }
  await sync.imap(imap, source, { now: 1000 })
  const first = current(db)[0][2]
  assert.equal(flags(db), 0)
  seen = true
  await sync.imap(imap, source, { now: 2000 })
  assert.equal(flags(db), 1)
  assert.equal(requests[1].changedSince, '18446744073709551555')
  assert.deepEqual(requests[2], { full: true, afterUid: 0 })
  capabilities = []
  await sync.imap(imap, source, { now: 3000 })
  assert.deepEqual(requests.at(-1), { full: false, afterUid: 5 })
  await sync.imap(imap, source, { now: 86405000 })
  assert.deepEqual(requests.at(-1), { full: true, afterUid: 0 })
  generation = '13'
  await assert.rejects(
    sync.imap(imap, {
      ...source,
      peek: async () => {
        throw new SyncFault('NETWORK')
      }
    }),
    /NETWORK/
  )
  assert.equal(current(db).length, 0)
  assert.equal(db.prepare('SELECT id FROM received_messages').pluck().get(), first)
  await sync.imap(imap, source)
  assert.equal(current(db).length, 1)
  assert.notEqual(current(db)[0][2], first)
  assert.equal(db.prepare('SELECT plain FROM messages WHERE id=?').pluck().get(first), '12')
  assert.equal(pollInterval('inbox'), 180000)
  assert.equal(pollInterval('sent'), 180000)
})

test('Graph 每目录独立保存不透明 nextLink，末页推进 delta，令牌失效重扫保留身份', async (t) => {
  const { db, vault } = mailStore(t)
  const sync = synchronizer(db)
  const next = 'opaque-1?x=%2F&n=01+z'
  const delta = 'delta-a?x=%3D'
  const sent = { ...graph, folderId: 'sent' }
  await sync.graph(sent, async () => graphPage('sent-1', 'delta-sent'))
  await assert.rejects(
    sync.graph(graph, async (link, options) => {
      assert.equal(options.idType, 'ImmutableId')
      if (link) throw new SyncFault('NETWORK')
      return { ...graphPage('a'), nextLink: next }
    }),
    /NETWORK/
  )
  const original = db.prepare("SELECT id FROM messages WHERE provider_key='graph:a'").pluck().get()
  assert.equal(sync.status('graph', 'inbox').complete, false)
  db.close()
  const { openCore } = await import('./mail-store.mjs')
  const core = openCore({ ...vault, fresh: false })
  try {
    const reload = synchronizer(core)
    await reload.graph(graph, async (link) => {
      assert.equal(link, next)
      return graphPage('b', delta)
    })
    assert.equal(JSON.parse(reload.status('graph', 'sent').after).delta, 'delta-sent')
    const old = reload.status('graph', 'inbox').generation
    const calls = []
    await reload.graph(graph, async (link) => {
      calls.push(link)
      if (link === delta) throw new SyncFault('TOKEN_EXPIRED')
      assert.equal(current(core).length, 1)
      return graphPage('a', 'delta-new')
    })
    assert.deepEqual(calls, [delta, undefined])
    assert.notEqual(reload.status('graph', 'inbox').generation, old)
    assert.equal(
      core.prepare("SELECT message_id FROM current_locations WHERE remote_id='a'").pluck().get(),
      original
    )
    assert.equal(
      core.prepare("SELECT count(*) FROM received_messages WHERE provider_key='graph:b'").pluck().get(),
      1
    )
    assert.equal(core.prepare('SELECT count(*) FROM messages').pluck().get(), 3)
  } finally {
    core.close()
  }
})

test('空页和缺页不等于删除，拒绝循环链接，解析缺口不报告完成', async (t) => {
  const { db } = mailStore(t)
  const sync = synchronizer(db)
  await sync.graph(graph, async () => graphPage('keep', 'delta'))
  await assert.rejects(
    sync.graph(graph, async () => ({ expected: [], items: [], deltaLink: 'new' })),
    /UNVERIFIED_EMPTY/
  )
  assert.equal(sync.status('graph', 'inbox').complete, false)
  await assert.rejects(
    sync.graph(graph, async () => ({ ...graphPage('keep'), nextLink: 'repeating' })),
    /INCOMPLETE/
  )
  const final = await sync.graph(graph, async () => ({
    expected: ['bad', 'missing'],
    items: [{ remoteId: 'bad', data: null }],
    deltaLink: 'end'
  }))
  assert.equal(final.failed, 2)
  assert.equal(final.complete, false)
  assert.equal(db.prepare('SELECT count(*) FROM received_messages').pluck().get(), 1)
  assert.equal(current(db).length, 0)
})

test('轮询从完成后计时，慢请求不重叠，暂停后不重复触发', async (t) => {
  const { pollMailbox } = await import('../src/worker/mail/sync.ts')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let count = 0
  const { promise, resolve } = Promise.withResolvers()
  const stop = pollMailbox(
    'inbox',
    () => {
      count++
      return promise
    },
    (e) => assert.fail(String(e))
  )
  t.mock.timers.tick(600000)
  assert.equal(count, 1)
  resolve()
  await Promise.resolve()
  t.mock.timers.tick(179999)
  assert.equal(count, 1)
  t.mock.timers.tick(1)
  assert.equal(count, 2)
  stop()
  await Promise.resolve()
  t.mock.timers.tick(600000)
  assert.equal(count, 2)
})
