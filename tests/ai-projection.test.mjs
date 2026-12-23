import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import PostalMime from 'postal-mime'
import { fixture } from './write-store.mjs'
import { identityStore } from '../src/worker/mail/identity.ts'
import { sample, where } from './mail-store.mjs'
import { versionOf, wire, deliver, choice } from './outbox-store.mjs'
import { enqueue } from '../src/worker/writing/outbox.ts'
import { assistant, preferences } from '../src/worker/ai/assistant.ts'
import { simulate } from '../src/worker/ai/simulated.ts'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { create } from '../src/worker/writing/compose.ts'
import { attach, strip } from '../src/worker/writing/parts.ts'
import { project } from '../src/worker/writing/projection.ts'
import { cloudDrafts } from '../src/worker/writing/cloud.ts'
import { visible, mime } from '../src/worker/writing/mime.ts'
const uuid = () => crypto.randomUUID()
const photo = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)
const plain = '请继续按 R3 施工。'
const translated = 'Please continue construction according to R3.'
const hidden = /内部批注|私有要点|未采用|旧译文|回译标记|私有指令/
async function scenario(t, branch, accountId) {
  const c = fixture(t),
    { db, vault } = c
  const id = identityStore(db).store(where(accountId, 1), {
    ...sample,
    subject: '现场审核 R4',
    text: 'R4 尚未获准施工。',
    to: [accountId + '@example.test']
  })
  const d = strip(create(db, { accountId, mode: 'reply', source: { accountId, id } }))
  d.editor.doc.content = [
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: plain,
          marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://example.test/r3' } }]
        }
      ]
    }
  ]
  d.editor.includeQuote = true
  d.privateState = {
    points: '私有要点',
    back: '回译标记',
    notes: '内部批注',
    old: '旧译文',
    suggestion: '未采用'
  }
  const cloud = cloudDrafts(db, vault)
  const one = await attach(db, vault, {
    draft: saveDraft(db, d),
    ticket: uuid(),
    inline: false,
    bytes: Buffer.from('MEP-B2-R03'),
    name: '图纸.txt',
    mime: 'text/plain'
  })
  const ticket = uuid()
  const image = await attach(db, vault, {
    draft: versionOf(one),
    ticket,
    inline: true,
    bytes: photo,
    name: '现场.png',
    mime: 'image/png',
    doc: {
      type: 'doc',
      content: [
        ...d.editor.doc.content,
        { type: 'image', attrs: { src: 'cid:' + ticket + '@relay.local', width: 300 } }
      ]
    }
  })
  preferences(db, accountId, { ...preferences(db, accountId), enabled: true })
  const w = assistant(db, async (id, p) => ({
    candidate: simulate(id, p),
    usage: { input: 20, output: 15 }
  }))
  const r = {
    draft: versionOf(image),
    jobId: uuid(),
    task: 'translate',
    modelRef: 'device',
    target: 'en',
    instruction: '私有指令'
  }
  const check = await choice(c, r.draft)
  const pending = w.suggest(r)
  const out = await pending
  await assert.rejects(enqueue(db, vault, check, true), /POLICY/)
  assert.equal(db.prepare('SELECT count(*) FROM outbox').pluck().get(), 0)
  assert.equal(out.changes[0].replacement, translated)
  assert.equal((await cloud.sync(r.draft)).state, 'synced')
  assert.doesNotMatch(
    db.prepare('SELECT body FROM simulated_drafts').pluck().get(),
    /Please continue|私有|未采用/
  )
  if (branch !== 'cancel') {
    const adopted = w.locate({ ...r, copy: branch === 'copy' })
    if (branch === 'accept') {
      image.editor.doc.content[0].content[0].text = adopted.changes[0].replacement
      saveDraft(db, strip(image))
    }
  }
  w.release(r)
  const latest = loadDraft(db, { accountId, id: d.id })
  const ref = versionOf(latest)
  const projection = await project(db, vault, latest)
  const preview = visible(projection)
  assert.equal((await cloud.sync(ref)).state, 'synced')
  const remote = db.prepare('SELECT body FROM simulated_drafts').pluck().get()
  const expected = branch === 'accept' ? translated : plain
  for (const body of [preview.html, preview.text, remote]) {
    assert.ok(body.includes(expected))
    assert.ok(!body.includes(branch === 'accept' ? plain : translated))
    assert.doesNotMatch(body, hidden)
    assert.match(body, /林工/)
    assert.match(body, /R4 尚未获准施工/)
  }
  return { c, ref, projection, preview, ticket }
}
async function inspect(raw, { preview, ticket }) {
  const m = await PostalMime.parse(raw)
  for (const k of ['html', 'text']) {
    assert.equal(m[k].trim().replaceAll('\r', ''), preview[k].trim().replaceAll('\r', ''))
    assert.doesNotMatch(m[k], hidden)
  }
  assert.match(m.html, /https:\/\/example.test\/r3/)
  assert.match(m.html, new RegExp('cid:' + ticket))
  assert.equal(m.attachments.length, 2)
  assert.deepEqual(
    Buffer.from(m.attachments.find((a) => a.contentId === '<' + ticket + '@relay.local>').content),
    photo
  )
  assert.equal(
    Buffer.from(m.attachments.find((a) => a.filename === '图纸.txt').content).toString(),
    'MEP-B2-R03'
  )
}
test('3.9c 三条路径分别核对候选期间的云草稿、收件人视图和最终 MIME', async (t) => {
  for (const branch of ['accept', 'cancel', 'copy']) {
    const v = await scenario(t, branch, 'gmail')
    await inspect(await mime(v.projection, '<c09@example.test>', Date.now()), v)
  }
})
test('T3-13 模拟实收 · 两个本机 TLS 邮箱、三条路径、附件和引用逐字节核对', async (t) => {
  for (const account of ['gmail', '163'])
    for (const branch of ['accept', 'cancel', 'copy']) {
      const v = await scenario(t, branch, account)
      const { c, ref } = v
      const item = await enqueue(c.db, c.vault, await choice(c, ref), true, () => 1000)
      const server = wire()
      await deliver(c, item, server)
      assert.equal(server.sink.messages.length, 1)
      assert.deepEqual(server.sink.envelopes, [['wang@example.test']])
      const raw = server.sink.messages[0]
      await inspect(raw, v)
      if (process.env.RELAY_RECEIPTS)
        await writeFile(join(process.env.RELAY_RECEIPTS, account + '-' + branch + '.eml'), raw, {
          mode: 0o600
        })
    }
})
