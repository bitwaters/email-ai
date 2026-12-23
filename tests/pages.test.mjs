import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailStore, sample, openCore } from './mail-store.mjs'
import { pageStore } from '../src/worker/mail/pages.ts'

const scope = { accountId: '163', folderId: 'inbox', generation: '1' }
const page = (data, overrides = {}) => ({
  ...scope,
  after: null,
  next: 'page-1',
  final: true,
  expected: data.map((_, n) => String(n + 1)),
  items: data.map((data, n) => ({ remoteId: String(n + 1), data })),
  ...overrides
})

test('1.2a · C19 两个邮箱的独立服务器清单，连续十轮逐条比较位置、身份、正文和索引', (t) => {
  const { db } = mailStore(t)
  const store = pageStore(db)
  const labelled = { ...sample, gmailId: '18446744073709551500' }
  const independent = { ...sample, text: '另一个同主题，重复 Message-ID' }
  const noId = { ...sample, messageIds: [], text: '没有 Message-ID' }
  const duplicate = { ...sample, messageIds: ['<a@x>', '<a@x>'], text: '同一字段出现两次' }
  const pages = [
    page([sample, independent, noId, duplicate]),
    page([sample], { folderId: 'project' }),
    page([labelled], { accountId: 'gmail' }),
    page([labelled], {
      accountId: 'gmail',
      folderId: 'project',
      expected: ['8'],
      items: [{ remoteId: '8', data: labelled }]
    })
  ]
  const inventory = [
    ['163', 'inbox', '1', sample.text, 'a'],
    ['163', 'inbox', '2', independent.text, 'b'],
    ['163', 'inbox', '3', noId.text, 'c'],
    ['163', 'inbox', '4', duplicate.text, 'd'],
    ['163', 'project', '1', sample.text, 'a'],
    ['gmail', 'inbox', '1', sample.text, 'e'],
    ['gmail', 'project', '8', sample.text, 'e']
  ]
  const ids = new Map()
  const locations = db
    .prepare(
      `SELECT l.account_id,l.folder_id,l.remote_id,m.plain,m.id FROM message_locations l
   JOIN messages m ON m.id=l.message_id AND m.account_id=l.account_id WHERE l.active=1 AND l.generation='1'
   ORDER BY 1,2,3`
    )
    .raw()
  for (let round = 1; round <= 10; round++) {
    for (const p of pages) {
      const result = store.commit({
        ...p,
        after: round === 1 ? null : 'round-' + (round - 1),
        next: 'round-' + round
      })
      assert.ok(result.complete)
    }
    const local = locations.all()
    assert.equal(local.length, inventory.length)
    for (const [i, entry] of inventory.entries()) {
      assert.deepEqual(local[i].slice(0, 4), entry.slice(0, 4))
      const id = local[i][4]
      if (!ids.has(entry[4])) ids.set(entry[4], id)
      assert.equal(id, ids.get(entry[4]))
    }
    assert.equal(new Set(ids.values()).size, 5)
    for (const table of ['messages', 'received_messages', 'index_changes'])
      assert.equal(
        db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
        5
      )
    t.diagnostic('第 ' + round + ' 轮 · 位置 7/7，消息 5/5，逐条差异 0，新增重复索引 0')
  }
})

test('1.2b 单封解析失败与漏取分别重试，重启后保留缺口和后续邮件', (t) => {
  const { db, vault } = mailStore(t)
  const store = pageStore(db)
  const p = page([sample, null, { ...sample, text: '后续邮件' }])
  p.expected.push('4')
  const result = store.commit(p)
  assert.equal(result.complete, false)
  assert.equal(result.failed, 2)
  assert.deepEqual(db.prepare('SELECT remote_id,code FROM sync_failures ORDER BY 1').raw().all(), [
    ['2', 'PARSE'],
    ['4', 'MISSING']
  ])
  assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(), 2)
  db.close()
  const reopened = openCore({ ...vault, fresh: false })
  try {
    const reload = pageStore(reopened)
    assert.deepEqual(reload.status('163', 'inbox'), result)
    assert.equal(reload.retry(scope, [{ remoteId: '2', data: null }]).failed, 2)
    assert.equal(
      reopened.prepare("SELECT attempts FROM sync_failures WHERE remote_id='2'").pluck().get(),
      2
    )
    assert.equal(
      reload.retry(scope, [{ remoteId: '2', data: { ...sample, text: '修复' } }]).complete,
      false
    )
    assert.throws(() => reload.retry(scope, [{ remoteId: '2', data: sample }]), /NOT_FAILED/)
    assert.equal(
      reload.retry(scope, [{ remoteId: '4', data: { ...sample, text: '补取' } }]).complete,
      true
    )
    assert.equal(reopened.prepare('SELECT count(*) FROM messages').pluck().get(), 4)
    assert.equal(reopened.prepare('SELECT count(*) FROM index_changes').pluck().get(), 4)
  } finally {
    reopened.close()
  }
})

test('断点写入失败回滚整页，重拉同页通过。拒绝过期、串页和跨世代响应', (t) => {
  const { db } = mailStore(t)
  const store = pageStore(db)
  const p = page([sample, null])
  db.exec(
    "CREATE TEMP TRIGGER stop_page BEFORE INSERT ON sync_checkpoints BEGIN SELECT raise(ABORT,'disk full');END"
  )
  assert.throws(() => store.commit(p), /disk full/)
  for (const table of [
    'messages',
    'message_locations',
    'sync_failures',
    'threads',
    'index_changes',
    'sync_checkpoints'
  ])
    assert.equal(
      db
        .prepare('SELECT count(*) FROM ' + table)
        .pluck()
        .get(),
      0
    )
  db.exec('DROP TRIGGER stop_page')
  const result = store.commit(p)
  assert.equal(result.failed, 1)
  assert.throws(() => store.commit(p), /STALE_PAGE/)
  assert.throws(
    () => store.commit({ ...p, after: p.next, next: 'page-2', expected: ['1'] }),
    /INVENTORY/
  )
  assert.throws(() => store.commit({ ...p, generation: '2' }), /GENERATION/)
  assert.deepEqual(store.status('163', 'inbox'), result)
})
