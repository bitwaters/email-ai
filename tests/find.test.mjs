import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mailbox } from './inbox-store.mjs'
import { localSearch, exactKeys } from '../src/worker/storage/local-search.ts'
import { readMessage } from '../src/worker/reading/read.ts'
import { searchOutput, searchInput } from '../src/shared/search.ts'
import { review } from '../src/worker/reading/risk.ts'
const schema = readFileSync(new URL('../src/worker/storage/search-v1.sql', import.meta.url), 'utf8')
async function fixture(t, economy = false) {
  const c = mailbox(t)
  if (economy) c.db.exec("UPDATE accounts SET storage='economy' WHERE id='gmail'")
  c.inbox.connect()
  await Promise.all(['gmail', '163'].map((id) => c.wait(id, 'completed')))
  c.inbox.setConnectivity('offline')
  const accountIds = ['gmail', '163', 'graph']
  let backend
  function reopen() {
    backend?.close()
    backend = localSearch(c.db, { ...c.vault, key: Buffer.from(c.vault.key) }, schema, () => false)
  }
  reopen()
  t.after(() => backend.close())
  const run = (text, options = {}) =>
    backend.dispatch({
      kind: 'search:query',
      input: searchInput.parse({
        text,
        accountIds: ['gmail', '163'],
        localOnly: true,
        queryId: randomUUID(),
        ...options
      })
    })
  const find = async (text, options) => {
    const r = await run(text, options)
    assert.ok(r.ok, JSON.stringify(r.error))
    return searchOutput.parse(r.value)
  }
  const rebuild = () =>
    backend.dispatch({ kind: 'search:index', input: { accountIds, action: 'rebuildText' } })
  return { ...c, reopen, find, run, rebuild, close: () => backend.close() }
}
test('1.7a C19 断网跨账号找王敏发票，按账号、联系人、主题、正文、附件名、精确编号限缩，逐条回库', async (t) => {
  const { db, find, run, list, vault } = await fixture(t)
  const mail = (await list('163')).items[0]
  for (const q of [
    '412',
    'INV-2026-0412',
    'from:王敏',
    'wang@example.test',
    'subject:发票',
    'body:412',
    'filename:发票登记.txt',
    'account:163 filetype:txt',
    'has:attachment is:unread from:王敏',
    'to:163@example.test 412'
  ]) {
    const r = await find(q)
    assert.equal(r.items.length, 1, q)
    assert.equal(r.items[0].source.id, mail.id)
    assert.equal(r.items[0].source.accountId, '163')
    assert.equal(r.incomplete, false)
  }
  const exact = (await find('INV-2026-0412')).items[0]
  assert.ok(exact.exact)
  assert.match(exact.snippet, /INV-2026-0412/)
  assert.equal((await find('发票登记.txt')).items[0].attachment.accountId, '163')
  assert.equal((await find('filename:发票登记.txt')).items[0].field, '附件名')
  assert.equal((await find('412', { accountIds: ['gmail'] })).items.length, 0)
  assert.equal((await find('INV-2026-412')).items.length, 0)
  assert.equal((await find('二期进度确认')).items.length, 2)
  assert.equal((await find('B2')).items.length, 1)
  assert.equal((await run('发票', { accountIds: ['missing'] })).error.code, 'POLICY')
  assert.equal((await run('*')).error.code, 'INPUT')
  assert.ok((await run('RE:')).ok)
  assert.ok((await run('发票" OR *')).ok)
  assert.equal(readFileSync(join(vault.dir, 'search.db')).includes(Buffer.from('SQLite format')), false)
  const target = { accountId: '163', id: mail.id }
  review(db, { action: 'report', target })
  assert.equal((await find('412')).items.length, 0)
  review(db, { action: 'falsePositive', target })
  assert.equal((await find('412')).items[0].source.id, mail.id)
  db.prepare("UPDATE messages SET content_state='removed' WHERE id=?").run(mail.id)
  assert.equal((await find('412')).items.length, 0)
})
test('1.7c 损坏索引不影响原信，单独重建后账号与命中 ID 一致，未下载范围不冒充完整', async (t) => {
  const c = await fixture(t, true)
  const first = await c.find('412')
  assert.ok(first.incomplete)
  const { accountId, id } = first.items[0].source
  c.close()
  writeFileSync(join(c.vault.dir, 'search.db'), Buffer.alloc(16384, 1))
  c.reopen()
  assert.equal((await c.run('412')).error.code, 'STORAGE')
  assert.match((await readMessage(c.db, { accountId, id }, c.vault)).detail.blocks[0].text, /412/)
  assert.ok((await c.rebuild()).ok)
  const second = await c.find('412')
  assert.deepEqual(first.items, second.items)
  assert.deepEqual(c.db.pragma('integrity_check'), [{ integrity_check: 'ok' }])
  assert.equal((await c.find('body:一季度资料')).items.length, 0)
  assert.equal((await c.find('412', { accountIds: ['163'] })).incomplete, false)
})
test('查询与写入共用编号和量值规则，保留前导零、连字符、数值和单位', async (t) => {
  const c = await fixture(t)
  const m = (await c.list('163')).items[0]
  c.db.prepare("UPDATE messages SET plain='MEP-B2-R03 15 kW' WHERE id=?").run(m.id)
  for (const text of ['15kW', '15 kW', 'MEP-B2-R03'])
    assert.equal((await c.find(text)).items[0].source.id, m.id, text)
  for (const text of ['-15kW', '1.5 kW', '150kW', 'MEP-B2-R3'])
    assert.equal((await c.find(text)).items.length, 0, text)
  assert.deepEqual([...exactKeys('R03 R3').keys()], ['R03', 'R3'])
})
