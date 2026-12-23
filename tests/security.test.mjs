import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { inspect } from '../src/worker/reading/inspect.ts'
import { fileAction, fileList } from '../src/worker/reading/files.ts'
import { review, risks } from '../src/worker/reading/risk.ts'
import { mailStore, where, sample } from './mail-store.mjs'
import { identityStore } from '../src/worker/mail/identity.ts'
import { digest, publish } from '../src/worker/storage/objects.ts'
import { readMessage } from '../src/worker/reading/read.ts'
const archive = (entries) => Buffer.from(zipSync(entries))
const bytes = Buffer.from('签收单 412')
const txt = 'text/plain'

test('1.6b C05、C17 异常身份和重要资料变更，误报不扩大信任范围', async (t) => {
  const { db, vault } = mailStore(t)
  const service = identityStore(db)
  const old = { ...sample, fromName: '清关组' }
  service.store(where('163', 1), old)
  const ref = {
    accountId: '163',
    id: service.store(where('163', 2), {
      ...old,
      from: 'new@example.test',
      receivedAt: 5000,
      replyTo: 'elsewhere@example.test',
      subject: 'DHL AWB 8829104',
      text: 'EORI 与签章发票。申请更换银行账户。'
    })
  }
  const item = await readMessage(db, ref, vault)
  assert.equal(item.detail.replyTo.address, 'elsewhere@example.test')
  for (const clue of ['回复地址', '可信渠道', '清关渠道', '同名联系人', 'wang@example.test'])
    assert.ok(item.detail.warnings.some((w) => w.includes(clue)))
  assert.deepEqual(risks({ from: sample.from, subject: sample.subject, text: sample.text }), [])
  assert.ok(
    risks({ from: 'other@example.test', label: 'wang@example.test', subject: '', text: '' }).length
  )
  assert.equal(review(db, { action: 'report', target: { ...ref, accountId: 'gmail' } }).ok, false)
  review(db, { action: 'report', target: ref })
  assert.equal(review(db, { action: 'quarantine' }).value.items.length, 1)
  assert.doesNotMatch((await readMessage(db, ref, vault)).html, /签章发票/)
  review(db, { action: 'falsePositive', target: ref })
  assert.equal(review(db, { action: 'quarantine' }).value.items.length, 0)
  const viewed = await readMessage(db, ref, vault)
  assert.match(viewed.html, /签章发票/)
  assert.ok(viewed.detail.warnings.some((w) => w.includes('可信渠道')))
  const log = review(db, { action: 'events' }).value.items
  assert.deepEqual(
    log.map((i) => i.kind),
    ['reviewed', 'quarantine']
  )
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT * FROM audit_events').all()),
    /@|DHL|EORI|签章|银行|清关/
  )
})

test('1.6c/d 模拟伪装、可执行扩展、归档内宏、压缩嵌套超限和安全文本', async () => {
  assert.equal(await inspect('签收.txt', txt, bytes), 'text')
  assert.equal(await inspect('账单.pdf', 'application/pdf', bytes), 'disguised')
  assert.equal(await inspect('图纸.pdf.exe', 'application/pdf', bytes), 'dangerous')
  assert.equal(await inspect('普通.pdf', 'application/pdf', Buffer.from('%PDF-1.4 sample')), 'save')
  const macro = archive({ 'word/vbaProject.bin': strToU8('inert') })
  assert.equal(await inspect('记录.docx', 'application/zip', macro), 'macro')
  let nested = archive({ '内容.txt': bytes })
  assert.equal(await inspect('压缩.zip', 'application/zip', nested), 'save')
  for (let i = 0; i < 3; i++) nested = archive({ 'nested.zip': nested })
  assert.equal(await inspect('压缩.zip', 'application/zip', nested), 'limit')
  const many = archive(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [String(i), bytes])))
  assert.equal(await inspect('超限.zip', 'application/zip', many), 'limit')
})

test('1.6c/d 加密附件受控读取，预览线程强退，其他邮件继续处理，误报不能放行危险文件', async (t) => {
  const { db, vault } = mailStore(t)
  const service = identityStore(db)
  const id = service.store(where('163', 1), {
    ...sample,
    parts: ['发票.txt', '伪装.pdf', '备注.txt'].map((filename, i) => ({
      filename,
      partId: String(i),
      mime: txt,
      size: bytes.length
    }))
  })
  const target = { accountId: '163', id }
  const key = await publish(vault, '163', bytes)
  db.prepare(
    "INSERT INTO blobs(account_id,id,object_key,digest,size_bytes,retention,verified_at) VALUES('163','part',?,?,?,'cache',1)"
  ).run(key, digest(bytes), bytes.length)
  db.prepare(
    "UPDATE attachments SET state='available',blob_id='part' WHERE account_id='163' AND message_id=?"
  ).run(id)
  const [a, b, c] = fileList(db, target).map(({ id, accountId }) => ({ id, accountId }))
  assert.equal((await fileAction(db, vault, { ...a, accountId: 'gmail' }, 'preview')).error, 'POLICY')
  const started = Promise.withResolvers()
  const pending = fileAction(db, vault, a, 'preview', (...args) =>
    inspect(...args, (worker) => started.resolve(worker))
  )
  const worker = await started.promise
  await worker.terminate()
  assert.equal((await pending).error, 'UNSUPPORTED')
  assert.equal(fileList(db, target)[0].state, 'save_only')
  assert.ok(service.store(where('gmail', 3), sample))
  assert.equal((await fileAction(db, vault, a, 'preview')).error, 'POLICY')
  assert.deepEqual(Buffer.from((await fileAction(db, vault, a, 'saveAs')).file.bytes), bytes)
  assert.equal((await fileAction(db, vault, b, 'preview')).error, 'UNSUPPORTED')
  review(db, { action: 'falsePositive', target })
  assert.equal((await fileAction(db, vault, b, 'preview')).error, 'POLICY')
  assert.equal((await fileAction(db, vault, c, 'preview')).file.finding, 'text')
  assert.ok(review(db, { action: 'events' }).value.items.some((e) => e.kind === 'file.interrupted'))
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT * FROM audit_events').all()),
    /@|伪装|发票|签收|备注/
  )
})
