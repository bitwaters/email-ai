import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './write-store.mjs'
import { mailStore } from './mail-store.mjs'
import { cloudDrafts } from '../src/worker/writing/cloud.ts'
import { loadDraft, saveDraft } from '../src/worker/writing/drafts.ts'
function service(t) {
  const c = fixture(t)
  const { db: server } = mailStore(t)
  const cloud = cloudDrafts(c.db, c.vault, server)
  const rows = () => server.prepare('SELECT * FROM simulated_drafts ORDER BY rowid').all()
  return { ...c, cloud, rows, server }
}
test('2.2d 默认手动，每个账户独立，远端只见当前正文和真正的信封，无隐藏内容或历史', async (t) => {
  const { d, db, cloud, rows } = service(t)
  d.editor.doc.attrs = { comment: '隐藏批注' }
  d.editor.doc.content[0].attrs = { history: '旧版本', prompt: '秘密' }
  d.editor.quote = '隐藏引用'
  d.editor.includeQuote = false
  Object.assign(d, saveDraft(db, d))
  await cloud.sync(d, false, true)
  assert.equal(rows().length, 0)
  assert.equal((await cloud.sync(d)).state, 'synced')
  assert.doesNotMatch(
    rows()[0].body,
    /隐藏|旧版本|秘密|要点|回译|未采用|history|private|suggestion|prompt/
  )
  assert.match(rows()[0].body, /核对 200 箱/)
  cloud.configure(d.accountId, true)
  assert.equal(cloud.automatic('163'), false)
  d.envelope.subject = '自动更新'
  Object.assign(d, saveDraft(db, d))
  await cloud.sync(d, false, true)
  assert.equal(rows()[0].version, 2)
  await cloud.sync(d)
  assert.equal(rows()[0].version, 2)
  cloud.configure(d.accountId, false)
  d.envelope.subject = '停止上传'
  Object.assign(d, saveDraft(db, d))
  await cloud.sync(d, false, true)
  assert.doesNotMatch(rows()[0].body, /停止上传/)
})
test('2.2b 对端变更不覆盖，重启后冲突仍可比较，保留两份，离线续传及远端写满', async (t) => {
  const { d, db, vault, cloud, rows, server } = service(t)
  Object.assign(d, saveDraft(db, d))
  await cloud.sync(d)
  server.exec(
    "UPDATE simulated_drafts SET version=2,body=json_set(body,'$.envelope.subject','手机端修改')"
  )
  d.envelope.subject = '本机修改'
  Object.assign(d, saveDraft(db, d))
  assert.equal((await cloud.sync(d)).state, 'conflict')
  const second = cloudDrafts(db, vault, server)
  assert.match(second.status(d).other, /手机端修改/)
  assert.equal(loadDraft(db, d).envelope.subject, '本机修改')
  await second.sync(d, true)
  assert.equal(rows().length, 2)
  assert.match(rows()[0].body, /手机端修改/)
  assert.match(rows()[1].body, /本机修改/)
  await second.resume(false)
  d.envelope.subject = '离线新版本'
  Object.assign(d, saveDraft(db, d))
  assert.equal((await second.sync(d)).state, 'queued')
  assert.doesNotMatch(rows()[1].body, /离线/)
  await second.resume(true)
  assert.match(rows()[1].body, /离线新版本/)
  server.exec(
    "CREATE TRIGGER unavailable BEFORE UPDATE ON simulated_drafts BEGIN SELECT RAISE(ABORT,'MAILBOX_FULL'); END"
  )
  d.envelope.subject = '本机仍可编辑'
  Object.assign(d, saveDraft(db, d))
  assert.equal((await second.sync(d)).state, 'failed')
  assert.equal(loadDraft(db, d).envelope.subject, '本机仍可编辑')
  assert.match(rows()[1].body, /离线新版本/)
})
