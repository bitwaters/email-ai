import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './write-store.mjs'
import { choice, queue, another } from './outbox-store.mjs'
import { enqueue } from '../src/worker/writing/outbox.ts'
import { saveDraft } from '../src/worker/writing/drafts.ts'
import { attach } from '../src/worker/writing/parts.ts'
test('T2-08 双击、同 ID 跨账号、重复意图、快照和附件保护、延迟外键', async (t) => {
  const c = fixture(t),
    { db, d, vault } = c
  const v = saveDraft(db, d)
  const uploaded = await attach(db, vault, {
    draft: v,
    ticket: randomUUID(),
    inline: false,
    bytes: Buffer.from('200 箱'),
    mime: 'text/plain',
    name: '资料.txt'
  })
  const draft = { ...v, revision: uploaded.revision }
  const request = await choice(c, draft)
  const run = (r = request, ok = true) => enqueue(db, vault, r, ok)
  await assert.rejects(run(request, false))
  const [a, b] = await Promise.all([run(), run()])
  assert.deepEqual(a, b)
  assert.equal(a.undoUntil - db.prepare('SELECT created_at FROM outbox').pluck().get(), 5000)
  assert.doesNotMatch(db.prepare('SELECT frozen_json FROM outbox').pluck().get(), /要点|回译|未采用/)
  assert.deepEqual(await run(request, false), a)
  await assert.rejects(run(await choice(c, draft)))
  await assert.rejects(run({ ...request, onReconnect: 'ask' }))
  const second = saveDraft(db, {
    ...d,
    accountId: '163',
    envelope: { ...d.envelope, identityId: '163@example.test' }
  })
  assert.equal(second.id, d.id)
  await assert.rejects(run({ ...request, draft: second }))
  await assert.rejects(run({ ...(await choice(c, second)), checkId: request.checkId }))
  assert.equal(db.prepare('SELECT count(*) FROM outbox').pluck().get(), 1)
  const sqls = [
    "UPDATE outbox SET frozen_json='{}'",
    "UPDATE drafts SET editor_json='{}'",
    "UPDATE draft_attachments SET blob_id='x'",
    'DELETE FROM draft_attachments',
    "INSERT INTO draft_attachments SELECT account_id,draft_id,revision,'other',blob_id,meta_json FROM draft_attachments",
    "UPDATE send_intents SET approved_targets_json='[]'",
    'INSERT OR REPLACE INTO outbox SELECT * FROM outbox'
  ]
  for (const sql of sqls) assert.throws(() => db.exec(sql))
  const { item } = await queue(c, another(d))
  assert.throws(
    () =>
      db
        .prepare("INSERT INTO send_attempts VALUES(?,?,1,?,0,NULL,?,'claimed',NULL)")
        .run('gmail', item.id, request.intentId, JSON.stringify(['wang@example.test'])),
    /invalid target set/
  )
  assert.throws(
    () =>
      db.transaction(() =>
        db.exec(
          "INSERT INTO outbox(account_id,id,intent_id,draft_id,draft_revision,message_id_header,frozen_json,created_at,undo_until,state) SELECT '163','other','missing',id,revision,'<m@test>','{}',1,1,'undo' FROM drafts WHERE account_id='163'"
        )
      )(),
    /FOREIGN KEY/
  )
  assert.equal(db.prepare('SELECT count(*) FROM outbox').pluck().get(), 2)
})
