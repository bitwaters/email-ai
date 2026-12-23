import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { suite } from './search-store.mjs'
import { digest, publish } from '../src/worker/storage/objects.ts'
import { partGrant } from '../src/worker/ai/policy.ts'
import { extractFile } from '../src/worker/reading/inspect.ts'
import { pdf } from '../src/worker/mail/sample-pdf.ts'
const doc = Buffer.from(
  zipSync({
    'word/document.xml': strToU8(
      '<w:document xmlns:w="urn:word"><w:body><w:p/><w:p><w:r><w:t>线路 RX-048</w:t></w:r></w:p></w:body></w:document>'
    )
  })
)
const sheet = Buffer.from(
  zipSync({
    'xl/workbook.xml': strToU8(
      '<workbook xmlns:r="urn:r"><sheets><sheet name="参数" r:id="r1"/></sheets></workbook>'
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>'
    ),
    'xl/sharedStrings.xml': strToU8('<sst><si><t>18 kW</t></si></sst>'),
    'xl/worksheets/sheet1.xml': strToU8(
      '<worksheet><row><c r="C10" t="s"><v>0</v></c></row></worksheet>'
    )
  })
)
test('5.1b/c 3.2c C17 加密对象提取页段及单元格，实际片段授权不能读取原件和图片', async (t) => {
  const { db, vault, msg, backend, find, engine, grant, calls, job } = suite(t)
  for (const [id, bytes] of [
    ['pdf', pdf('Reference QP-112')],
    ['docx', doc],
    ['xlsx', sheet],
    ['bad', Buffer.from('%PDF-invalid')],
    ['scan', pdf('')],
    ['missing', null]
  ]) {
    if (bytes)
      db.prepare("INSERT INTO blobs VALUES('gmail',?,?,?,?,'keep',1,NULL)").run(
        id,
        await publish(vault, 'gmail', bytes),
        digest(bytes),
        bytes.length
      )
    db.prepare(
      "INSERT INTO attachments(account_id,id,message_id,part_id,filename,kind,state,blob_id) VALUES('gmail',?,?,?,?,'attachment',?,?)"
    ).run(
      id,
      msg.id,
      id,
      'report.' + (['docx', 'xlsx'].includes(id) ? id : 'pdf'),
      bytes ? 'available' : 'pending',
      bytes ? id : null
    )
  }
  for (let i = 0; i < 5; i++) assert.ok(await backend.extractNext())
  assert.equal(await backend.extractNext(), false)
  const initial = (await find('filetype:pdf')).items[0].coverage
  assert.match(initial.join(','), /解析失败/)
  assert.match(initial.join(','), /疑似扫描件/)
  assert.match(initial.join(','), /未下载/)
  for (const [q, loc] of [
    ['QP-112', '第 1 页'],
    ['RX-048', '第 2 段'],
    ['18kW', '参数!C10']
  ]) {
    const hit = (await find(q)).items[0]
    assert.ok(hit?.locator.includes(loc), JSON.stringify(initial))
    assert.ok(hit.attachment)
  }
  assert.equal((await extractFile('huge.pdf', '', Buffer.alloc(13 * 1024 * 1024))).status, '超限')
  assert.equal(
    (
      await extractFile(
        'locked.docx',
        '',
        Buffer.concat([
          Buffer.from('d0cf11e0a1b11ae1', 'hex'),
          Buffer.from('EncryptedPackage', 'utf16le')
        ])
      )
    ).status,
    '已加密'
  )
  const ref = { ...msg, part: { id: 'pdf', form: 'fragment' } }
  const g = engine()
  grant({ allowParts: [partGrant('gmail', ref, 'Reference QP-112')] })
  await g.run({ ...job, sources: [ref] }).result
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1].blocks[0].text, 'Reference QP-112')
  for (const form of ['image', 'original'])
    assert.throws(() => g.run({ ...job, sources: [{ ...msg, part: { id: 'pdf', form } }] }), /POLICY/)
  db.exec("UPDATE attachments SET blob_id=NULL WHERE id='pdf'")
  assert.equal((await find('QP-112')).items.length, 0)
  assert.throws(() => g.run({ ...job, sources: [ref] }), /POLICY/)
})
