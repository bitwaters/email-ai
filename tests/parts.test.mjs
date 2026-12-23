import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './write-store.mjs'
import { openCore } from './mail-store.mjs'
import { loadDraft, saveDraft, head } from '../src/worker/writing/drafts.ts'
import { attach, parts, readPart, strip } from '../src/worker/writing/parts.ts'
import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'

test('T2-04 C15 原件移走、加密重开、附件和 CID 独立可读，错账号或损坏拒绝，移除仍有历史引用', async (t) => {
  const { d, db, vault } = fixture(t)
  const file = join(vault.dir, '原件.txt')
  const bytes = Buffer.from('R03 — 已核对')
  await writeFile(file, bytes)
  const draft = saveDraft(db, d)
  const fileId = randomUUID()
  const v2 = await attach(db, vault, {
    draft,
    ticket: fileId,
    inline: false,
    bytes: await readFile(file),
    name: '原件.txt',
    mime: 'text/plain'
  })
  await rename(file, file + '.moved')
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
  const version = { ...draft, revision: v2.revision }
  const upload = {
    draft: version,
    ticket,
    inline: true,
    bytes: photo,
    name: '截图.png',
    mime: 'image/png',
    doc
  }
  await assert.rejects(attach(db, vault, { ...upload, bytes }), /UNSUPPORTED/)
  const v3 = await attach(db, vault, upload)
  assert.equal(v3.parts.length, 2)
  assert.throws(
    () => saveDraft(db, { ...strip(v3), attachments: [{ accountId: '163', id: fileId }] }),
    /POLICY/
  )
  assert.equal(head(db, d), 3)
  db.close()
  const next = openCore({ ...vault, fresh: false })
  try {
    const third = loadDraft(next, v3)
    assert.deepEqual(third.editor.doc, doc)
    const [a, b] = parts(next, third)
    assert.deepEqual(await readPart(next, vault, d.accountId, a), bytes)
    assert.deepEqual(await readPart(next, vault, d.accountId, b), photo)
    await assert.rejects(readPart(next, vault, '163', a))
    const removed = saveDraft(next, { ...strip(third), editor: d.editor, attachments: [] })
    assert.equal(parts(next, removed).length, 0)
    assert.equal(parts(next, third).length, 2)
    const key = next.prepare('SELECT object_key FROM blobs WHERE id=?').pluck().get(b.blobId)
    const path = join(vault.dir, 'objects', key)
    assert.equal((await readFile(path)).includes(photo), false)
    await writeFile(path, Buffer.alloc(100, 0))
    await assert.rejects(readPart(next, vault, d.accountId, b))
  } finally {
    next.close()
  }
})
