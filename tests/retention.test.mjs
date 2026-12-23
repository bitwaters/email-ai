import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { mailbox } from './inbox-store.mjs'
import { mailStore } from './mail-store.mjs'
import { simulatedProvider } from '../src/worker/mail/device.ts'
import { readObject, digest } from '../src/worker/storage/objects.ts'
import { readMessage } from '../src/worker/reading/read.ts'
import { fileList } from '../src/worker/reading/files.ts'

const fixture = (t, options = {}) => mailbox(t, { ...options, downloads: true })
function config(client, id, mode, retention = 'sync') {
  client.db.prepare('UPDATE accounts SET storage=?,retention=? WHERE id=?').run(mode, retention, id)
}
const ref = (m) => ({ accountId: m.accountId, id: m.id })
async function archive(client, m, action = 'archiveLocal') {
  const result = await client.inbox.dispatch({
    kind: 'messages:change',
    input: { action, intentId: randomUUID(), items: [{ ...ref(m), revision: m.revision }] }
  })
  assert.ok(result.value[0].result.ok)
}
test('1.1b 经济模式保留所有元数据，近期优先，老信离线显示缺口，按需补齐', async (t) => {
  const c = fixture(t)
  config(c, 'gmail', 'economy')
  c.inbox.connect('gmail')
  await c.wait('gmail', 'completed')
  const list = await c.list('gmail')
  assert.equal(list.items.length, 9)
  assert.equal(
    c.db
      .prepare(
        "SELECT count(*) FROM messages WHERE account_id='gmail' AND content_state='headers' AND plain IS NULL AND html IS NULL AND clean_text IS NULL"
      )
      .pluck()
      .get(),
    2
  )
  const oldest = ref(list.items.at(-1))
  assert.equal(fileList(c.db, oldest)[0].state, 'remote')
  c.inbox.setConnectivity('offline')
  c.inbox.hydrate(oldest)
  assert.equal((await readMessage(c.db, oldest, c.vault)).detail.blocks[0].text, '正文尚未下载')
  const status = await c.inbox.dispatch({ kind: 'sync:status', input: { accountId: 'gmail' } })
  assert.match(status.value[0].covered.join(), /2 封较早正文尚未下载/)
  c.inbox.setConnectivity('online')
  await c.wait('gmail', 'completed')
  c.inbox.hydrate(oldest)
  c.inbox.setConnectivity('offline')
  assert.match((await readMessage(c.db, oldest, c.vault)).detail.blocks[0].text, /一季度资料/)
})
test('1.1b 标准只取附件清单，完整归档自动取原件及附件，密文校验，默认缓存、固定和跨账号拒绝', async (t) => {
  const c = fixture(t)
  config(c, '163', 'full')
  c.inbox.connect()
  await Promise.all(['gmail', '163'].map((id) => c.wait(id, 'completed')))
  const original = c.db
    .prepare(
      "SELECT count(*) FROM attachments WHERE account_id=? AND kind='original' AND blob_id IS NOT NULL"
    )
    .pluck()
  assert.equal(original.get('163'), 8)
  assert.equal(original.get('gmail'), 1)
  const first = (await c.list('gmail')).items[0]
  const part = fileList(c.db, first)[0]
  assert.equal(part.state, 'remote')
  assert.equal((await c.inbox.file({ ...ref(part), accountId: '163' }, 'download')).error.code, 'POLICY')
  assert.equal(fileList(c.db, (await c.list('163')).items[0])[0].state, 'kept')
  assert.ok((await c.inbox.file(ref(part), 'download')).ok)
  const blob = c.db
    .prepare(
      'SELECT b.* FROM attachments a JOIN blobs b ON a.account_id=b.account_id AND a.blob_id=b.id WHERE a.id=?'
    )
    .get(part.id)
  assert.equal(blob.retention, 'cache')
  const path = join(c.vault.dir, 'objects', blob.object_key)
  assert.equal((await readFile(path)).includes(Buffer.from('MEP-B2-R03')), false)
  const data = await readObject(c.vault, 'gmail', blob.object_key)
  assert.equal(digest(data), blob.digest)
  assert.match(data.toString(), /MEP-B2-R03/)
  c.db.exec("INSERT INTO backup_points VALUES('b','snapshot',1,'t',NULL,'active',NULL,1)")
  assert.equal((await c.inbox.file(ref(part), 'releaseCache')).error.code, 'POLICY')
  c.db.exec('UPDATE backup_points SET pinned=0')
  assert.ok((await c.inbox.file(ref(part), 'releaseCache')).ok)
  await assert.rejects(readFile(path), { code: 'ENOENT' })
  assert.ok((await c.inbox.file(ref(part), 'download')).ok)
  c.inbox.setConnectivity('offline')
  assert.ok((await c.inbox.file(ref(part), 'keep')).ok)
  c.inbox.setConnectivity('online')
  await c.wait('gmail', 'completed')
  await c.wait('163', 'completed')
  assert.equal((await c.inbox.file(ref(part), 'releaseCache')).error.code, 'POLICY')
  assert.equal(fileList(c.db, first)[0].state, 'kept')
})
test('1.4d 两台电脑共享模拟状态，本地归档仅在本机生效，其他设备与服务端位置不变', async (t) => {
  const server = mailStore(t)
  const shared = { provider: simulatedProvider(server.db), now: Date.now() }
  const a = fixture(t, shared),
    b = fixture(t, shared)
  for (const c of [a, b]) {
    c.inbox.connect('163')
    await c.wait('163', 'completed')
  }
  const m = (await a.list('163')).items[0]
  await archive(a, m)
  await a.wait('163', 'completed')
  assert.equal((await a.list('163', { archived: true })).items[0].id, m.id)
  assert.equal((await a.list('163')).items.length, 6)
  await b.run('163', 'refresh')
  await b.wait('163', 'completed')
  assert.equal((await b.list('163')).items.length, 7)
  assert.equal((await b.list('163', { archived: true })).items.length, 0)
  assert.equal(server.db.prepare('SELECT count(*) FROM simulation_events').pluck().get(), 0)
})
test('远程明确删除时普通副本按策略清理，个人、固定、草稿、备份和本地归档保留', async (t) => {
  const server = mailStore(t)
  const shared = { provider: simulatedProvider(server.db), now: Date.now() }
  const clients = []
  for (const mode of ['sync', 'personal', 'keep', 'archive', 'draft', 'backup']) {
    const c = fixture(t, shared)
    config(c, '163', 'standard', mode === 'personal' ? 'personal' : 'sync')
    c.inbox.connect('163')
    await c.wait('163', 'completed')
    const m = (await c.list('163')).items[0]
    const part = fileList(c.db, m)[0]
    assert.ok((await c.inbox.file(ref(part), 'download')).ok)
    if (mode === 'keep') assert.ok((await c.inbox.file(ref(part), 'keep')).ok)
    if (mode === 'archive') {
      await archive(c, m)
      await c.wait('163', 'completed')
    }
    if (mode === 'backup')
      c.db.exec("INSERT INTO backup_points VALUES('b','snapshot',1,'t',NULL,'active',NULL,1)")
    if (mode === 'draft')
      c.db
        .prepare("INSERT INTO drafts VALUES('163','draft',1,'reply',?,'{}','{}','{}',NULL,1)")
        .run(m.id)
    clients.push({ mode, c, m })
  }
  const account = clients[0].c.db.prepare("SELECT * FROM accounts WHERE id='163'").get()
  assert.ok(shared.provider.apply(account, { kind: 'removed', folder: 'inbox', uid: 7 }, '1'))
  for (const { mode, c, m } of clients) {
    await c.run('163', 'refresh')
    await c.wait('163', 'completed')
    assert.equal((await c.list('163')).items.length, 6)
    const view = await readMessage(c.db, ref(m), c.vault)
    if (mode === 'sync') {
      assert.equal(view, undefined)
      assert.equal(c.db.prepare("SELECT count(*) FROM blobs WHERE account_id='163'").pluck().get(), 0)
      assert.deepEqual(await readdir(join(c.vault.dir, 'objects')), [])
    } else {
      assert.equal((await c.list('163', { archived: true })).items[0].id, m.id, mode)
      assert.match(view.detail.warnings.join(), /远端已删除/)
      assert.match(view.detail.blocks[0].text, /412/)
      assert.notEqual(view.detail.files[0].state, 'remote')
    }
  }
})
test('空间不足暂停归档，重试可恢复，新文件关联事务失败不报告保存，重新同步清理无主候选', async (t) => {
  let free = 1
  const c = fixture(t, { available: async () => free })
  config(c, '163', 'full')
  c.inbox.connect('163')
  const partial = await c.wait('163', 'partial')
  assert.match(partial.covered.join(), /空间不足/)
  assert.equal(c.db.prepare('SELECT count(*) FROM blobs').pluck().get(), 0)
  const m = (await c.list('163')).items[0]
  assert.equal(fileList(c.db, m)[0].state, 'remote')
  free = 100 * 1024 ** 2
  await c.run('163', 'retry')
  await c.wait('163', 'completed')
  assert.equal(fileList(c.db, m)[0].state, 'kept')
  c.inbox.connect('gmail')
  await c.wait('gmail', 'completed')
  const item = (await c.list('gmail')).items[0]
  const part = fileList(c.db, item)[0]
  c.db.exec(
    "CREATE TRIGGER storage_fault BEFORE UPDATE OF blob_id ON attachments BEGIN SELECT RAISE(ABORT,'fault'); END"
  )
  assert.equal((await c.inbox.file(ref(part), 'download')).error.code, 'STORAGE')
  assert.equal(fileList(c.db, item)[0].state, 'remote')
  const candidate = c.db.prepare('SELECT object_key FROM object_cleanup').pluck().get()
  assert.ok(candidate)
  c.db.exec('DROP TRIGGER storage_fault')
  await c.run('gmail', 'refresh')
  await c.wait('gmail', 'completed')
  await assert.rejects(readFile(join(c.vault.dir, 'objects', candidate)), { code: 'ENOENT' })
  assert.equal(fileList(c.db, m)[0].state, 'kept')
})
