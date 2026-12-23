import { change, records } from '../src/worker/ai/memory.ts'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { writeFile, readFile, rename, stat } from 'node:fs/promises'
import { fixture } from './write-store.mjs'
import { openCore } from './mail-store.mjs'
import { queue, wire, deliver } from './outbox-store.mjs'
import { daily, restorePoint } from '../src/worker/storage/daily.ts'
import { parts, readPart, attach, strip } from '../src/worker/writing/parts.ts'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { view, submit } from '../src/worker/writing/outbox.ts'
const full = (t) => {
  const c = fixture(t)
  const root = { dir: join(c.vault.dir, 'archive'), key: randomBytes(32), fresh: false }
  const target = { dir: join(c.vault.dir, 'restored'), key: randomBytes(32), fresh: false }
  return { ...c, root, target, b: daily(c.db, c.vault, root) }
}
test('2.5a、c C20 日快照、两次增量、独立恢复、引用固定、旧队列未知且不重放', async (t) => {
  const c = full(t),
    { db, vault, d, b, root, target } = c
  const add = (draft, name) =>
    attach(db, vault, {
      draft,
      ticket: randomUUID(),
      name,
      mime: 'text/plain',
      inline: false,
      bytes: Buffer.from(name)
    })
  const first = await add(saveDraft(db, d), '一.txt')
  const { item } = await queue(c, { ...d, id: randomUUID() })
  const remember = change(db, {
    accountId: 'gmail',
    action: 'save',
    item: {
      category: 'term',
      scope: 'account',
      name: '',
      localOnly: true,
      text: 'RFI 统一译为技术澄清单'
    }
  })
  const filter = JSON.stringify({
    accountIds: ['gmail', '163'],
    text: 'from:wang 15 kW',
    localOnly: true,
    filters: { unread: true }
  })
  const savedId = randomUUID()
  db.prepare('INSERT INTO saved_searches VALUES(?,?,?,?)').run(savedId, '两邮箱设备', filter, 100)
  const a = await b.due(86400000)
  assert.equal(a.added, 1)
  assert.equal(await b.due(86400001), undefined)
  const second = await add({ accountId: d.accountId, id: d.id, revision: 2 }, '二.txt')
  change(db, {
    accountId: 'gmail',
    action: 'correct',
    target: { id: remember.id, revision: 1 },
    text: 'RFI 统一译为技术问询单'
  })
  const b2 = await b.due(86400000 * 2)
  assert.equal(b2.added, 1)
  const last = saveDraft(db, {
    ...strip(second),
    attachments: second.attachments.slice(1),
    envelope: { ...d.envelope, subject: '变更单 R3' }
  })
  const third = await b.take(86400000 * 3, () => {
    assert.ok(db.prepare('SELECT 1 FROM backup_points WHERE pinned=1').get())
    saveDraft(db, { ...strip(loadDraft(db, last)), ...last })
  })
  assert.equal(third.added, 0)
  assert.equal(third.files.length, 2)
  assert.equal((await b.verify(b2.id)).added, 1)
  assert.equal((await b.verify(a.id)).files.length, 1)
  const server = wire()
  await deliver(c, item, server)
  const child = spawnSync(
    process.execPath,
    ['tests/restore-child.mjs', root.dir, third.id, target.dir],
    { input: Buffer.concat([root.key, target.key]) }
  )
  assert.equal(child.status, 0, child.stderr.toString())
  assert.deepEqual(JSON.parse(child.stdout.toString()), { calls: 0, state: 'unknown' })
  const fresh = openCore(target)
  try {
    assert.equal(
      fresh.prepare('SELECT filter_json FROM saved_searches WHERE id=?').pluck().get(savedId),
      filter
    )
    const memory = records(fresh, 'gmail').find((n) => n.id === remember.id)
    assert.equal(memory.revision, 2)
    assert.equal(memory.text, 'RFI 统一译为技术问询单')
    const restored = loadDraft(fresh, { accountId: d.accountId, id: d.id })
    assert.equal(restored.revision, last.revision)
    assert.equal(restored.envelope.subject, '变更单 R3')
    assert.deepEqual(
      restored.parts.map((p) => p.name),
      ['二.txt']
    )
    for (const x of [first, second, restored])
      for (const file of parts(fresh, x))
        assert.deepEqual(await readPart(fresh, target, d.accountId, file), Buffer.from(file.name))
    assert.equal(
      fresh
        .prepare('SELECT count(*) FROM accounts WHERE disconnected=0 OR secret_ref IS NOT NULL')
        .pluck()
        .get(),
      0
    )
    assert.equal(view(fresh, item).state, 'unknown')
    fresh.exec('UPDATE accounts SET disconnected=0')
    await submit(fresh, target, item, { transport: server.transport })
    assert.equal(server.sink.messages.length, 1)
    assert.equal(fresh.prepare('SELECT count(*) FROM send_attempts').pluck().get(), 0)
  } finally {
    fresh.close()
  }
  await b.take(86400000 * 4)
  assert.equal(b.list().length, 3)
  await assert.rejects(b.verify(a.id))
  await b.verify(b2.id)
  await assert.rejects(restorePoint(root, b2.id, target), /CONFLICT/)
})
test('2.5b 错钥、缺件和损坏阻止发布，健康库不动', async (t) => {
  const { db, d, vault, b, root, target } = full(t)
  const v = await attach(db, vault, {
    draft: saveDraft(db, d),
    ticket: randomUUID(),
    name: '必需.txt',
    mime: 'text/plain',
    inline: false,
    bytes: Buffer.from('200 箱')
  })
  const a = await b.take()
  await assert.rejects(restorePoint({ ...root, key: randomBytes(32) }, a.id, target))
  const file = join(root.dir, 'objects', a.files[0].object_key)
  await rename(file, file + '.missing')
  await assert.rejects(restorePoint(root, a.id, target))
  await writeFile(file, Buffer.alloc(64))
  await assert.rejects(restorePoint(root, a.id, target))
  await assert.rejects(stat(target.dir))
  assert.equal((await readPart(db, vault, d.accountId, parts(db, v)[0])).toString(), '200 箱')
  assert.equal(
    (await readFile(join(root.dir, a.id, 'core.db'))).includes(Buffer.from('私有要点')),
    false
  )
})
import { mailbox } from './inbox-store.mjs'
import { inboxService } from '../src/worker/mail/inbox.ts'
import { fileList } from '../src/worker/reading/files.ts'
test('2.5b 可补取缓存只在备份解除引用，恢复后重新授权再下载', async (t) => {
  const c = mailbox(t, { downloads: true })
  c.inbox.connect('gmail')
  await c.wait('gmail', 'completed')
  const m = (await c.list('gmail')).items[0]
  const part = fileList(c.db, m)[0]
  const ref = { accountId: 'gmail', id: part.id }
  assert.ok((await c.inbox.file(ref, 'download')).ok)
  const root = { dir: join(c.vault.dir, 'local'), key: randomBytes(32), fresh: false }
  const target = { ...root, dir: join(c.vault.dir, 'revived'), key: randomBytes(32) }
  const b = daily(c.db, c.vault, root)
  const a = await b.take()
  assert.ok(a.omitted > 0)
  await restorePoint(root, a.id, target)
  const fresh = openCore(target)
  const inbox = inboxService(fresh, () => {}, { vault: target })
  try {
    assert.equal(fileList(c.db, m)[0].state, 'available')
    assert.equal(fileList(fresh, m)[0].state, 'remote')
    fresh.exec("UPDATE accounts SET disconnected=0 WHERE id='gmail'")
    inbox.connect('gmail')
    for (let i = 0; i < 200 && inbox.status('gmail').state !== 'completed'; i++)
      await new Promise((r) => setTimeout(r, 10))
    const downloaded = await inbox.file(ref, 'download')
    assert.ok(downloaded.ok, JSON.stringify(downloaded))
    assert.equal(fileList(fresh, m)[0].state, 'available')
  } finally {
    inbox.close()
    fresh.close()
  }
})
