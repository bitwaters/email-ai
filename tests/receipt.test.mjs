import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import PostalMime from 'postal-mime'
import { fixture } from './write-store.mjs'
import { saveDraft } from '../src/worker/writing/drafts.ts'
import { attach } from '../src/worker/writing/parts.ts'
import { project } from '../src/worker/writing/projection.ts'
import { targets, visible, mime } from '../src/worker/writing/mime.ts'
import { loopback } from '../src/worker/writing/loopback.ts'

test('2.1c C15 TLS 本地实收，独立解析双正文、回复链、密送、CID、普通件及清洗', async (t) => {
  const { d, db, vault } = fixture(t)
  d.envelope.bcc = [{ address: 'Bcc@EXAMPLE.test' }]
  d.envelope.cc = [{ address: 'cc@example.test' }]
  d.editor.doc.content[0].content[0].text += ' <script>测试</script>'
  const draft = saveDraft(db, d)
  const bytes = Buffer.from('200 箱')
  const v = await attach(db, vault, {
    draft,
    ticket: randomUUID(),
    inline: false,
    bytes,
    name: '材料.txt',
    mime: 'text/plain'
  })
  const ticket = randomUUID()
  const photo = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
  const doc = {
    ...d.editor.doc,
    content: [
      ...d.editor.doc.content,
      { type: 'image', attrs: { src: 'cid:' + ticket + '@relay.local', width: 300 } }
    ]
  }
  const image = await attach(db, vault, {
    draft: { ...draft, revision: v.revision },
    ticket,
    inline: true,
    bytes: photo,
    name: '截图.png',
    mime: 'image/png',
    doc
  })
  const p = await project(db, vault, image)
  p.references = ['<a@example.test>', '<b@example.test>']
  p.inReplyTo = p.references[1]
  const raw = await mime(p, '<c@example.test>', Date.now())
  const list = targets(p).map((x) => x.address)
  for (const provider of ['gmail', '163']) {
    const sink = { messages: [], envelopes: [] }
    const result = await loopback(provider, p.envelope.identityId, list, raw, sink)
    assert.equal(result.code, 250)
    assert.equal(sink.messages.length, 1)
    assert.deepEqual(sink.envelopes, [['wang@example.test', 'cc@example.test', 'Bcc@example.test']])
    const wire = sink.messages[0]
    assert.doesNotMatch(wire.toString(), /bcc:|bcc@/im)
    for (const part of ['related', 'alternative', 'mixed']) assert.ok(wire.includes('multipart/' + part))
    const mail = await PostalMime.parse(wire)
    assert.equal(mail.inReplyTo, p.inReplyTo)
    assert.equal(mail.references, p.references.join(' '))
    assert.equal(mail.subject, p.envelope.subject)
    assert.equal(mail.cc[0].address, 'cc@example.test')
    const norm = (s) => s.trim().replaceAll('\r', '')
    assert.equal(norm(mail.text), norm(visible(p).text))
    assert.equal(norm(mail.html), norm(visible(p).html))
    assert.doesNotMatch(mail.html, /<script>|隐藏|私有|未采用/)
    assert.match(mail.html, new RegExp('cid:' + ticket))
    assert.equal(mail.attachments.length, 2)
    assert.deepEqual(
      Buffer.from(mail.attachments.find((a) => a.contentId === '<' + ticket + '@relay.local>').content),
      photo
    )
    assert.deepEqual(Buffer.from(mail.attachments.find((a) => a.filename === '材料.txt').content), bytes)
  }
})
