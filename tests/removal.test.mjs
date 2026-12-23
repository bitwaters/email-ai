import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mailbox } from './inbox-store.mjs'
import { mailStore, openCore } from './mail-store.mjs'
import { removalService } from '../src/worker/mail/removal.ts'
import { accountService } from '../src/worker/mail/accounts.ts'
import { simulatedProvider } from '../src/worker/mail/device.ts'
import { inboxService } from '../src/worker/mail/inbox.ts'
import { readMessage } from '../src/worker/reading/read.ts'
import { fileList } from '../src/worker/reading/files.ts'
import { localSearch } from '../src/worker/storage/local-search.ts'
import { openDatabase } from '../src/worker/storage/database.ts'
import { searchInput } from '../src/shared/search.ts'
import { removalApproval } from '../src/main/removal.mts'
const schema = readFileSync(new URL('../src/worker/storage/search-v1.sql', import.meta.url), 'utf8')
const request = ({ accountId, planId }, action = 'disconnect') => ({
  accountId,
  planId,
  action,
  approvalId: randomUUID()
})
const addDraft = (db, revision) =>
  db
    .prepare("INSERT INTO drafts VALUES('163','draft',?,'reply',NULL,'{}','{}','{}',NULL,1)")
    .run(revision)
const backend = (c, overrides = {}) =>
  removalService(c.db, {
    disconnect: c.inbox.disconnect,
    cleanup: c.inbox.cleanup,
    purge: c.search.purge,
    ...overrides
  })
async function fixture(t) {
  const server = mailStore(t)
  const provider = simulatedProvider(server.db)
  const c = mailbox(t, { provider, downloads: true })
  const { db, inbox, vault } = c
  const account = db.prepare("SELECT * FROM accounts WHERE id='163'").get()
  const remote = () => provider.snapshot(account).data
  const before = remote()
  inbox.connect()
  await Promise.all(['gmail', '163'].map((id) => c.wait(id, 'completed')))
  const first = (await c.list('163')).items[0]
  const part = fileList(db, first)[0]
  assert.ok((await inbox.file({ accountId: '163', id: part.id }, 'download')).ok)
  const blob = db
    .prepare(
      "SELECT b.id,b.object_key FROM attachments a JOIN blobs b ON a.account_id=b.account_id AND b.id=a.blob_id WHERE a.account_id='163' AND a.id=?"
    )
    .get(part.id)
  addDraft(db, 1)
  db.prepare("INSERT INTO draft_attachments VALUES('163','draft',1,'a',?,'{}')").run(blob.id)
  db.prepare(
    "UPDATE messages SET local_archived=1,revision=revision+1 WHERE account_id='163' AND id=?"
  ).run(first.id)
  db.exec(`INSERT INTO saved_searches VALUES ('both','两账号','{"accountIds":["163","gmail"]}',1),('other','仅常用','{"accountIds":["gmail"]}',1),('global','全局','{}',1);
 INSERT INTO pending_operations(id,account_id,kind,target_json,intent_json,state,created_at) VALUES('pending','163','flag','{}','{}','queued',1);
 INSERT INTO drafts VALUES('gmail','draft',1,'new',NULL,'{}','{}','{}',NULL,1);`)
  const path = join(vault.dir, 'objects', blob.object_key)
  assert.ok(existsSync(path))
  const search = localSearch(db, { ...vault, key: Buffer.from(vault.key) }, schema, () => false)
  t.after(() => search.close())
  const find = () =>
    search.dispatch({
      kind: 'search:query',
      input: searchInput.parse({
        text: '412',
        accountIds: ['163'],
        localOnly: true,
        queryId: randomUUID()
      })
    })
  assert.equal((await find()).value.items[0].source.id, first.id)
  return {
    ...c,
    search,
    find,
    first,
    path,
    checkRemote: () => {
      assert.deepEqual(remote(), before)
      assert.deepEqual(server.db.prepare('SELECT * FROM simulation_events').all(), [])
    }
  }
}

test('1.5h 确认仅绑定预览、账号、动作与时限，取消、替换、伪造和重放无效', async (t) => {
  const { db } = mailStore(t)
  const service = removalService(db, {})
  const plan = { ...service.inspect('163').value, accountId: randomUUID() }
  const approval = removalApproval()
  const { accountId, planId } = plan
  const choice = { accountId, planId, action: 'disconnect' }
  const confirm = (yes = true) =>
    approval.confirm({ ...choice, purpose: 'remove' }, async (p, purge) => {
      assert.equal(p, plan)
      assert.equal(purge, false)
      return yes
    })
  assert.equal(await confirm(), undefined)
  approval.observe(plan)
  assert.equal(await confirm(false), undefined)
  for (const patch of [
    { accountId: randomUUID() },
    { planId: randomUUID() },
    { action: 'purgeLocal' },
    { approvalId: randomUUID() }
  ])
    assert.equal(approval.consume({ ...choice, approvalId: await confirm(), ...patch }), false)
  const input = { ...choice, approvalId: await confirm() }
  assert.ok(approval.consume(input))
  assert.equal(approval.consume(input), false)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  approval.observe(plan)
  const late = { ...choice, approvalId: await confirm() }
  t.mock.timers.tick(30001)
  assert.equal(approval.consume(late), false)
  const stale = service.inspect('163').value
  t.mock.timers.tick(120001)
  assert.equal((await service.remove(request(stale, 'purgeLocal'))).error.code, 'POLICY')
})

test('1.5h 本机预览包含草稿和归档。新增同一草稿版本使计划失效，断开后仍可看正文、文件与搜索', async (t) => {
  const c = await fixture(t)
  const { db, inbox, path, checkRemote } = c
  const service = backend(c)
  const plan = service.inspect('163').value
  assert.equal(plan.localDrafts, 1)
  assert.equal(plan.localArchives, 1)
  assert.equal(plan.localMessages, 8)
  assert.ok(plan.localFiles > 0)
  assert.equal(plan.affectedSearches, 1)
  assert.equal(plan.pendingChanges, 1)
  addDraft(db, 2)
  assert.equal((await service.remove(request(plan, 'purgeLocal'))).error.code, 'CONFLICT')
  assert.equal((await service.remove(request(plan, 'purgeLocal'))).error.code, 'POLICY')
  assert.equal(db.prepare("SELECT disconnected FROM accounts WHERE id='163'").pluck().get(), 0)
  const replaced = service.inspect('163').value
  db.exec(`UPDATE saved_searches SET filter_json='{"accountIds":["163"]}' WHERE id='both'`)
  assert.equal((await service.remove(request(replaced, 'purgeLocal'))).error.code, 'CONFLICT')
  const next = service.inspect('163').value
  assert.equal(next.localDrafts, 1)
  assert.ok((await service.remove(request(next))).ok)
  assert.equal((await c.run('163', 'resume')).error.code, 'AUTH')
  assert.equal(inbox.status('163').state, 'disconnected')
  assert.ok((await readMessage(db, c.first, c.vault)).detail.blocks.length)
  assert.ok(existsSync(path))
  assert.equal((await c.find()).value.items[0].source.id, c.first.id)
  assert.equal(db.prepare("SELECT count(*) FROM drafts WHERE account_id='163'").pluck().get(), 2)
  checkRemote()
})

test('1.5h 清理事务失败保留断开状态和引用，重试仅清指定本机账号，检索、文件和远端分别核对', async (t) => {
  const c = await fixture(t)
  const { db, path, checkRemote } = c
  const service = backend(c)
  const purge = () => service.remove(request(service.inspect('163').value, 'purgeLocal'))
  const other = await c.list('gmail')
  db.exec("CREATE TRIGGER interrupt BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT,'fault'); END")
  assert.equal((await purge()).error.code, 'STORAGE')
  assert.equal(db.prepare("SELECT disconnected FROM accounts WHERE id='163'").pluck().get(), 1)
  assert.equal(db.prepare('SELECT count(*) FROM draft_attachments').pluck().get(), 1)
  assert.ok(db.prepare("SELECT 1 FROM saved_searches WHERE id='both'").get())
  assert.equal(db.prepare('SELECT count(*) FROM object_cleanup').pluck().get(), 0)
  assert.ok(existsSync(path))
  assert.equal((await c.find()).value.items[0].source.id, c.first.id)
  db.exec('DROP TRIGGER interrupt')
  assert.ok((await purge()).ok)
  assert.equal(service.inspect('163').error.code, 'POLICY')
  assert.equal((await c.find()).error.code, 'POLICY')
  for (const table of [
    'messages',
    'drafts',
    'draft_attachments',
    'attachments',
    'pending_operations',
    'blobs',
    'index_changes',
    'folders'
  ])
    assert.equal(
      db
        .prepare('SELECT count(*) FROM ' + table + " WHERE account_id='163'")
        .pluck()
        .get(),
      0,
      table
    )
  assert.equal(db.prepare("SELECT count(*) FROM drafts WHERE account_id='gmail'").pluck().get(), 1)
  assert.deepEqual(db.prepare('SELECT id FROM saved_searches ORDER BY id').pluck().all(), [
    'global',
    'other'
  ])
  assert.deepEqual(await c.list('gmail'), other)
  assert.equal(existsSync(path), false)
  assert.deepEqual(db.pragma('foreign_key_check'), [])
  const index = openDatabase({ ...c.vault, fresh: false, readonly: true }, 'search', schema)
  try {
    assert.equal(index.prepare("SELECT count(*) FROM documents WHERE account_id='163'").pluck().get(), 0)
    assert.ok(index.prepare("SELECT 1 FROM documents WHERE account_id='gmail'").get())
    assert.equal(
      index.prepare('SELECT 1 FROM terms WHERE rowid NOT IN (SELECT rowid FROM documents)').get(),
      undefined
    )
    assert.deepEqual(index.pragma('foreign_key_check'), [])
  } finally {
    index.close()
  }
  checkRemote()
})

test('1.5h 提交后文件清理中断，旧账号立即不可访问，重开密文库幂等续做', async (t) => {
  const c = await fixture(t)
  const service = backend(c, {
    cleanup: async () => {
      throw Error('IO')
    }
  })
  const result = await service.remove(request(service.inspect('163').value, 'purgeLocal'))
  assert.equal(result.error.code, 'NEEDS_REVIEW')
  assert.equal(service.inspect('163').error.code, 'POLICY')
  assert.ok(existsSync(c.path))
  const vault = { ...c.vault, key: Buffer.from(c.vault.key), fresh: false }
  c.search.close()
  c.inbox.close()
  c.db.close()
  const db = openCore(vault)
  const inbox = inboxService(db, () => {}, { vault })
  const search = localSearch(db, { ...vault, key: Buffer.from(vault.key) }, schema, () => false)
  t.after(() => {
    search.close()
    inbox.close()
    db.close()
  })
  const pending = db.prepare("SELECT count(*) FROM index_changes WHERE op='purge_account'").pluck()
  assert.equal(pending.get(), 1)
  const next = backend({ db, inbox, search })
  assert.equal(await next.resume(), true)
  assert.equal(pending.get(), 0)
  assert.equal(existsSync(c.path), false)
  assert.equal(await next.resume(), true)
  c.checkRemote()
})

test('T1-16 断开前授权或普通重测不能重连。新授权恢复原账号，清除后再加获得新 ID', async (t) => {
  const { db } = mailStore(t)
  db.exec('DELETE FROM accounts')
  const user = { address: 'relay@example.test', preset: 'gmail' }
  const call = accountService(db)
  const auth = async () => (await call({ kind: 'accounts:authorize', input: user })).value
  async function add() {
    const login = user.address
    const input = {
      ...user,
      provider: 'imap_smtp',
      ...(await auth()),
      settings: {
        version: 1,
        profile: { version: 1, label: '测试', aliases: [], signature: '' },
        storage: 'standard',
        retention: 'sync',
        proxy: 'direct',
        imap: { host: 'imap.example.test', port: 993, login, security: 'tls' },
        smtp: { host: 'smtp.example.test', port: 465, login, security: 'tls' }
      }
    }
    assert.equal((await call({ kind: 'accounts:test', input })).value.receive, '通过')
    return (await call({ kind: 'accounts:save', input })).value
  }
  const { accountId } = await add()
  const prior = await auth()
  const service = removalService(db, {
    disconnect: async () => {},
    cleanup: async () => {},
    purge: () => {}
  })
  assert.ok((await service.remove(request(service.inspect(accountId).value))).ok)
  const list = async () => (await call({ kind: 'accounts:list' })).value[0]
  assert.equal((await list()).state, 'disconnected')
  const test = (reauthorization) =>
    call({
      kind: 'accounts:test',
      input: {
        ...user,
        provider: 'imap_smtp',
        settings: { version: 1, refreshAccountId: accountId, revision: 2, reauthorization }
      }
    })
  assert.equal((await test()).error.code, 'AUTH')
  assert.equal((await test(prior.credentialHandle)).error.code, 'AUTH')
  assert.equal((await test((await auth()).credentialHandle)).value.receive, '通过')
  assert.equal((await list()).state, 'connected')
  assert.equal((await list()).accountId, accountId)
  assert.ok((await service.remove(request(service.inspect(accountId).value, 'purgeLocal'))).ok)
  assert.notEqual((await add()).accountId, accountId)
})

test('1.5h 待核移动不得清除，等待停止期间出现新草稿须再次预览', async (t) => {
  const c = await fixture(t)
  c.db.exec("UPDATE pending_operations SET kind='move',state='checking' WHERE id='pending'")
  const service = backend(c)
  assert.equal(
    (await service.remove(request(service.inspect('163').value, 'purgeLocal'))).error.code,
    'POLICY'
  )
  c.db.exec("UPDATE pending_operations SET state='done' WHERE id='pending'")
  const changed = backend(c, {
    disconnect: async (id) => {
      await c.inbox.disconnect(id)
      addDraft(c.db, 2)
    }
  })
  assert.equal(
    (await changed.remove(request(changed.inspect('163').value, 'purgeLocal'))).error.code,
    'CONFLICT'
  )
  assert.ok(existsSync(c.path))
  assert.equal(c.db.prepare("SELECT count(*) FROM drafts WHERE account_id='163'").pluck().get(), 2)
  assert.equal(c.inbox.status('163').state, 'disconnected')
  c.checkRemote()
})

import { embedding } from './embedding-store.mjs'
import { setPolicy } from '../src/worker/ai/access.ts'
import { totals } from '../src/worker/ai/budget.ts'
import { discard, publish, digest } from '../src/worker/storage/objects.ts'
test('5.4d C18/20 删除部分文件后中断，复开继续清理双索引、全局引用和跨账号筛选，费用只结转一次', async (t) => {
  const c = await fixture(t)
  const { db, vault } = c
  setPolicy(db, '163', { enabled: true, providers: ['device'] })
  const vec = embedding(c)
  t.after(() => vec.close())
  const estimate = await vec.quote({ accountId: '163' })
  assert.ok(estimate.messages > 0)
  vec.use('start', { accountId: '163', estimateId: estimate.estimateId })
  for (let i = 0; i <= estimate.messages && vec.use('status', { accountId: '163' }).phase === 'running'; i++)
    await new Promise((resolve) => setImmediate(resolve))
  assert.equal(vec.use('status', { accountId: '163' }).phase, 'complete')
  const folder = vec.path('163', 'device')
  const bytes = Buffer.from('other encrypted object')
  const file = await publish(vault, '163', bytes)
  db.prepare("INSERT INTO blobs VALUES('163','extra',?,?,?,'keep',0,NULL)").run(
    file,
    digest(bytes),
    bytes.length
  )
  db.exec(`INSERT INTO rules VALUES('mixed',NULL,'test','{"accounts":["163","gmail"]}','{}',1,1);
 INSERT INTO ai_usage VALUES('charged','163','vector-job',0,'simulated','embed','vector',date('now'),'CNY','{}',NULL,220,NULL,'calling','{}')`)
  const service = backend(c, {
    purge: (id) => {
      vec.purge(id)
      c.search.purge(id)
    },
    cleanup: async () => {
      await discard(vault, file)
      throw Error('INTERRUPT')
    }
  })
  const remove = (action) => service.remove(request(service.inspect('163').value, action))
  assert.ok((await remove('disconnect')).ok)
  assert.equal((await remove('purgeLocal')).error.code, 'POLICY')
  assert(existsSync(folder))
  db.exec("UPDATE ai_usage SET state='unknown' WHERE id='charged'")
  db.exec(
    "CREATE TRIGGER rollback_probe AFTER DELETE ON accounts BEGIN SELECT RAISE(ABORT,'probe'); END"
  )
  assert.equal((await remove('purgeLocal')).error.code, 'STORAGE')
  assert(existsSync(folder))
  assert(db.prepare("SELECT 1 FROM rules WHERE id='mixed'").get())
  db.exec('DROP TRIGGER rollback_probe')
  assert.equal((await remove('purgeLocal')).error.code, 'NEEDS_REVIEW')
  assert.equal((await c.find()).error.code, 'POLICY')
  assert(!existsSync(folder) && !existsSync(join(vault.dir, 'objects', file)) && existsSync(c.path))
  assert(!db.prepare("SELECT 1 FROM saved_searches WHERE id='both'").get())
  assert(!db.prepare("SELECT 1 FROM rules WHERE id='mixed'").get())
  assert.equal(totals(db).day, 220)
  const reopened = { ...vault, key:Buffer.from(vault.key), fresh: false }
  c.search.close()
  c.inbox.close()
  vec.close()
  db.close()
  const next = openCore(reopened)
  const inbox = inboxService(next, () => {}, { vault: reopened })
  const text = localSearch(next, { ...reopened, key: Buffer.from(reopened.key) }, schema, () => false)
  const vectors = embedding({ db: next, vault: reopened })
  t.after(() => {
    inbox.close()
    text.close()
    vectors.close()
    next.close()
  })
  const retry = backend(
    { db: next, inbox, search: text },
    {
      purge: (id) => {
        vectors.purge(id)
        text.purge(id)
      }
    }
  )
  assert(await retry.resume())
  assert(await retry.resume())
  assert(!existsSync(c.path))
  assert.equal(totals(next).day, 220)
  assert.deepEqual(next.pragma('foreign_key_check'), [])
  assert.equal(next.prepare('SELECT count(*) FROM object_cleanup').pluck().get(), 0)
  c.checkRemote()
})
