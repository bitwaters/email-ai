import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { rename, writeFile, readFile, unlink, stat } from 'node:fs/promises'
import { fixture } from './write-store.mjs'
import { saveDraft } from '../src/worker/writing/drafts.ts'
import { attach } from '../src/worker/writing/parts.ts'
import {
  createMedium,
  saveExternal,
  catchUp,
  rememberMedium,
  catalog,
  pin,
  retained
} from '../src/worker/storage/medium.ts'
import { verifyPoint } from '../src/worker/storage/daily.ts'
export async function add(c, n) {
  const draft = saveDraft(c.db, { ...c.d, id: randomUUID() })
  return attach(c.db, c.vault, {
    draft,
    ticket: randomUUID(),
    name: n + '.txt',
    mime: 'text/plain',
    inline: false,
    bytes: Buffer.from('secret ' + n)
  })
}
const day = 86400000
test('6.2a、b、d 本机目标，模拟移动盘在 4/5 断开，重连补做，映射目录拒绝并发和损坏增量', async (t) => {
  const c = fixture(t),
    { db, vault } = c
  const local = await createMedium(vault.dir, join(vault.dir, 'local.key'))
  await add(c, 1)
  const original = await saveExternal(db, vault, local, day)
  assert.equal(original.added, 1)
  const m = await createMedium(vault.dir, join(vault.dir, 'movable.key'))
  await rememberMedium(db, vault, m)
  const first = await catchUp(db, vault, day)
  for (let i = 2; i <= 5; i++) await add(c, i)
  let unplugged = false
  await assert.rejects(
    saveExternal(db, vault, m, day * 2, async (fraction) => {
      if (fraction === 0.8) {
        unplugged = true
        await rename(m.dir, m.dir + '-gone')
        throw Error('DETACHED')
      }
    }),
    /DETACHED/
  )
  assert.equal(unplugged, true)
  await assert.rejects(catchUp(db, vault, day * 2))
  await rename(m.dir + '-gone', m.dir)
  assert.deepEqual(
    (await catalog(m)).map((p) => p.id),
    [first.id]
  )
  assert.equal((await verifyPoint(m, first.id)).files.length, 1)
  const second = await catchUp(db, vault, day * 2)
  assert.equal(second.files.length, 5)
  assert.equal(await catchUp(db, vault, day * 2 + 1), undefined)
  assert.equal(db.prepare('SELECT sum(pinned) FROM backup_points').pluck().get(), 0)
  const nas = await createMedium(vault.dir, join(vault.dir, 'share.key'))
  const lock = join(nas.dir, '.writer')
  await writeFile(lock, 'other')
  await assert.rejects(saveExternal(db, vault, nas, day), { code: 'EEXIST' })
  assert.equal(await readFile(lock, 'utf8'), 'other')
  await unlink(lock)
  const base = await saveExternal(db, vault, nas, day)
  await add(c, 6)
  const extra = await saveExternal(db, vault, nas, day * 2)
  const ref = extra.files.find((f) => !base.files.some((b) => b.object_key === f.object_key))
  assert.equal(extra.added, 1)
  await writeFile(join(nas.dir, 'objects', ref.object_key), 'bad')
  await assert.rejects(verifyPoint(nas, extra.id), new RegExp(ref.object_key))
  await verifyPoint(nas, base.id)
  await assert.rejects(saveExternal(db, vault, nas, day * 3), /INCOMPLETE/)
})
test('6.2d 日周月轮换，保护点跨期，释放后保留共享对象，清理独占文件', async (t) => {
  const all = Array.from({ length: 731 }, (_, i) => ({
    id: String(i),
    at: Date.UTC(2025, 0, 1) + i * day,
    protected: i === 0
  }))
  const keep = retained(all)
  assert.ok(keep.has('0') && keep.has('730') && keep.has('724') && !keep.has('1'))
  assert.equal(
    new Set(
      all
        .filter((p) => keep.has(p.id) && !p.protected)
        .map((p) => new Date(p.at).toISOString().slice(0, 7))
    ).size,
    12
  )
  const c = fixture(t),
    { db, vault } = c
  const m = await createMedium(vault.dir, join(vault.dir, 'rotate.key'))
  await add(c, 1)
  await add(c, 2)
  const first = await saveExternal(db, vault, m, day)
  await pin(m, first.id, true)
  const retired = first.files[0].object_key
  db.prepare(
    'DELETE FROM draft_attachments WHERE blob_id IN(SELECT id FROM blobs WHERE object_key=?)'
  ).run(retired)
  db.prepare('DELETE FROM blobs WHERE object_key=?').run(retired)
  for (let n = 1; n <= 8; n++) await saveExternal(db, vault, m, day + n * 1000)
  assert.equal((await catalog(m)).length, 2)
  await verifyPoint(m, first.id)
  await pin(m, first.id, false)
  const last = await saveExternal(db, vault, m, day + 10000)
  assert.equal((await catalog(m)).length, 1)
  await assert.rejects(stat(join(m.dir, 'objects', retired)), { code: 'ENOENT' })
  assert.equal((await verifyPoint(m, last.id)).files.length, 1)
})
