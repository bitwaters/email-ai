import { fixture } from './write-store.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailStore, openCore } from './mail-store.mjs'
import { create } from '../src/worker/writing/compose.ts'
import { loadDraft, saveDraft, head, drafts } from '../src/worker/writing/drafts.ts'
test('T2-03 追加版本与私有字段分离，旧写入、写满或授权错配不改最后成功版本，密文重开可读', (t) => {
  const { db, vault, d } = fixture(t)
  assert.equal(saveDraft(db, d).revision, 1)
  assert.throws(() => saveDraft(db, d), /CONFLICT/)
  d.revision = 1
  assert.throws(
    () => saveDraft(db, { ...d, envelope: { ...d.envelope, identityId: 'x@example.test' } }),
    /POLICY/
  )
  d.envelope.subject = '第二版'
  assert.equal(saveDraft(db, d).revision, 2)
  assert.equal(loadDraft(db, d).envelope.subject, '现场复核')
  const rows = db.prepare('SELECT * FROM drafts').all()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].editor_json.includes('私有要点'), false)
  assert.equal(rows[0].private_json.includes('私有要点'), true)
  db.exec(
    "CREATE TEMP TRIGGER full BEFORE INSERT ON drafts BEGIN SELECT RAISE(ABORT,'SQLITE_FULL'); END"
  )
  assert.throws(() => saveDraft(db, { ...d, revision: 2 }), /SQLITE_FULL/)
  assert.equal(head(db, d), 2)
  db.close()
  const next = openCore({ ...vault, fresh: false })
  try {
    assert.equal(drafts(next).items[0].revision, 2)
    assert.equal(loadDraft(next, { accountId: d.accountId, id: d.id }).envelope.subject, '第二版')
    assert.deepEqual(loadDraft(next, d).privateState, d.privateState)
  } finally {
    next.close()
  }
})
