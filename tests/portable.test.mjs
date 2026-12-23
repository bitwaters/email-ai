import { activate } from '../src/main/profile.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { writeFile, unlink, readFile } from 'node:fs/promises'
import { fixture } from './write-store.mjs'
import { queue, wire, deliver } from './outbox-store.mjs'
import { saveDraft } from '../src/worker/writing/drafts.ts'
import { attach } from '../src/worker/writing/parts.ts'
import { change, records } from '../src/worker/ai/memory.ts'
import { policy, setPolicy } from '../src/worker/ai/access.ts'
import { config, totals } from '../src/worker/ai/budget.ts'
import { tasks, invoice } from './task-store.mjs'
import { createTask } from '../src/worker/tasks/manual.ts'
import { view, submit } from '../src/worker/writing/outbox.ts'
import { reviewOnConnect } from '../src/worker/writing/sent.ts'
import { saveExternal, createMedium, openMedium } from '../src/worker/storage/medium.ts'
import { planRestore, openArchive, reconcile } from '../src/worker/storage/restore.ts'
import { verified } from '../src/worker/storage/daily.ts'
function note(db, text) {
  return change(db, {
    accountId: 'gmail',
    action: 'save',
    item: { category: 'term', scope: 'account', name: '', localOnly: false, text }
  })
}
async function file(c) {
  const draft = saveDraft(c.db, { ...c.d, id: randomUUID() })
  await attach(c.db, c.vault, {
    draft,
    ticket: randomUUID(),
    name: '交底.txt',
    mime: 'text/plain',
    inline: false,
    bytes: Buffer.from('现场交底')
  })
}
test('6.2c 附件独立修复，记忆冲突保留新版，旧计划和权限变化拒绝，独立旧记忆仅待确认', async (t) => {
  const c = fixture(t),
    { db, vault } = c
  const a = note(db, '旧称')
  await file(c)
  const m = await createMedium(vault.dir, join(vault.dir, 'backup.key'))
  const b = await saveExternal(db, vault, m)
  change(db, { action: 'correct', accountId: 'gmail', target: { id: a.id, revision: 1 }, text: '新称' })
  const ref = b.files[0]
  await unlink(join(vault.dir, 'objects', ref.object_key))
  const p = await planRestore(m, b.id, 'attachments', vault)
  assert.equal(p.summary.added, 1)
  await p.apply(p.summary.planId)
  await assert.rejects(p.apply(p.summary.planId), /CONFLICT/)
  assert.equal((await verified(vault, ref)).toString(), '现场交底')
  const old = await planRestore(m, b.id, 'memory', vault)
  assert.equal(old.summary.conflicts, 1)
  await old.apply(old.summary.planId)
  assert.equal(records(db, 'gmail')[0].text, '新称')
  const next = fixture(t)
  const stale = await planRestore(m, b.id, 'memory', next.vault)
  setPolicy(next.db, 'gmail', { memory: false })
  await assert.rejects(stale.apply(stale.summary.planId), /CONFLICT/)
  assert.equal(records(next.db, 'gmail').length, 0)
  const clean = fixture(t)
  const valid = await planRestore(m, b.id, 'memory', clean.vault)
  await valid.apply(valid.summary.planId)
  const n = records(clean.db, 'gmail')[0]
  assert.equal(n.localOnly, true)
  assert.equal(n.state, 'pending')
  assert.equal(policy(clean.db, 'gmail').cloud, false)
})
test('6.2–6.3 C20 离线迁移七类资料，独立密钥，核对较新账本或缺口，Sent 为空不补投', async (t) => {
  const c = fixture(t),
    { db, vault } = c
  const s = tasks(t, c)
  const key = join(vault.dir, 'migrate.key')
  const media = await createMedium(vault.dir, key)
  await file(c)
  note(db, 'RFI 译作技术问询单')
  db.prepare("INSERT INTO rules VALUES('term1','gmail','glossary','{}',?,1,1)").run(
    JSON.stringify({ word: 'RFI', value: '技术问询单', target: 'zh-CN' })
  )
  await s.receive(invoice)
  createTask(db, { title: '现场复核', accountId: 'gmail' })
  const { item } = await queue(c)
  const at = Date.now()
  const b = await saveExternal(db, vault, media, at)
  const server = wire({ loseFinal: true })
  await deliver(c, item, server)
  assert.equal(server.sink.messages.length, 1)
  db.prepare(
    "INSERT INTO ai_usage VALUES('later','gmail','job',?,'simulated','test','analysis',?,'CNY','{}',NULL,2000000,2000000,'settled','{}')"
  ).run(at + 10, new Date(at).toISOString().slice(0, 10))
  const wrong = join(vault.dir, 'wrong.key')
  await writeFile(wrong, randomBytes(32))
  await assert.rejects(openMedium(media.dir, wrong))
  const root = await openMedium(media.dir, key)
  const target = fixture(t)
  const current = join(target.vault.dir, 'core.db')
  target.db.close()
  await writeFile(current, 'damaged')
  for (const hasLedger of [true, false]) {
    const id = randomUUID()
    const dest = { dir: join(target.vault.dir, id), key: randomBytes(32), fresh: false }
    const plan = await planRestore(root, b.id, 'full', hasLedger ? vault : target.vault)
    assert.equal(plan.summary.snapshotAt, at)
    await plan.apply(plan.summary.planId, dest)
    await activate(target.vault.dir, id)
    assert.equal(await readFile(current, 'utf8'), 'damaged')
    const restored = openArchive(dest, false)
    try {
      const count = (table) =>
        restored
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get()
      for (const table of [
        'messages',
        'drafts',
        'todos',
        'memories',
        'archived_analysis',
        'todo_inputs'
      ])
        assert.ok(count(table) > 0, table)
      assert.equal(count("rules WHERE kind='glossary'"), 1)
      assert.equal(count('accounts WHERE disconnected=0 OR cloud_ai=1 OR secret_ref IS NOT NULL'), 0)
      assert.equal((await verified(dest, b.files[0])).toString(), '现场交底')
      assert.equal(view(restored, item).state, 'unknown')
      assert.equal(count('simulated_sent'), 0)
      if (hasLedger) reconcile(restored, db)
      assert.equal(totals(restored, at).day, hasLedger ? 2000000 : 0)
      assert.equal(config(restored).reviewAt, at)
      restored.exec('UPDATE accounts SET disconnected=0')
      reviewOnConnect(restored, 'gmail')
      await submit(restored, dest, item, { transport: server.transport })
      assert.equal(server.sink.messages.length, 1)
      assert.equal(view(restored, item).state, 'unknown')
      assert.equal(policy(restored, 'gmail').config.enabled, false)
    } finally {
      restored.close()
    }
  }
  const plan = await planRestore(root, b.id, 'full')
  await writeFile(join(root.dir, 'objects', b.files[0].object_key), 'bad')
  await assert.rejects(plan.apply(plan.summary.planId, target.vault), /INCOMPLETE/)
  assert.equal(await readFile(current, 'utf8'), 'damaged')
})
