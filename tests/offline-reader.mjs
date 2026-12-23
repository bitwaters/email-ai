import assert from 'node:assert/strict'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { Socket } from 'node:net'
import { mock } from 'node:test'
import { randomBytes } from 'node:crypto'
import { recover } from '../src/worker/storage/recovery.ts'
import { openDatabase } from '../src/worker/storage/database.ts'
import { readObject } from '../src/worker/storage/objects.ts'

async function run(home, target, recovery) {
  const network = mock.method(Socket.prototype, 'connect', () => {
    throw Error('offline')
  })
  const newKey = randomBytes(32)
  const pickPackage = async () => {
    const packages = (await readdir(home)).filter((name) => name.endsWith('.relay'))
    assert.equal(packages.length, 1)
    return join(home, packages[0])
  }
  const chosen = await pickPackage()
  assert.ok(chosen.endsWith('.relay'))
  await assert.rejects(recover(chosen, randomBytes(32), target, newKey))
  assert.deepEqual(await readdir(target), [])
  const [object] = await readdir(join(chosen, 'objects'))
  const file = join(chosen, 'objects', object)
  const receipt = Buffer.from('签收单 200 箱')
  const original = await readFile(file)
  assert.ok(!original.includes(receipt))
  assert.ok(!(await readFile(join(chosen, 'core.db'))).includes(Buffer.from('请核对签收单')))
  await writeFile(file, original.subarray(0, -1))
  await assert.rejects(recover(chosen, recovery, target, newKey))
  assert.deepEqual(await readdir(target), [])
  await writeFile(file, original)
  const active = await recover(chosen, recovery, target, newKey)
  recovery.fill(0)
  const restored = { dir: active, key: newKey, fresh: false }
  const check = openDatabase(restored, 'core', '')
  try {
    const result = check
      .prepare(
        `SELECT m.revision,m.plain,b.object_key,d.editor_json,r.content_json
      FROM messages m JOIN attachments a ON a.account_id=m.account_id AND a.message_id=m.id
      JOIN blobs b ON b.account_id=a.account_id AND b.id=a.blob_id
      JOIN drafts d ON d.account_id=m.account_id AND d.ref_message_id=m.id
      JOIN draft_attachments da ON da.account_id=d.account_id AND da.draft_id=d.id AND da.revision=d.revision AND da.blob_id=b.id
      JOIN memories r ON r.account_id=m.account_id AND json_extract(r.evidence_json,'$.source')=m.id`
      )
      .get()
    assert.deepEqual(result, {
      revision: 2,
      plain: '已收到 200 箱',
      object_key: object,
      editor_json: '{"text":"请核对签收单"}',
      content_json: '{"term":"签收单"}'
    })
    assert.deepEqual(await readObject(restored, 'demo', object), receipt)
    await assert.rejects(recover(chosen, randomBytes(32), target, newKey))
    assert.deepEqual(await readdir(target), [active.split(sep).at(-1)])
    assert.equal(check.prepare('SELECT revision FROM messages').pluck().get(), 2)
    assert.equal(network.mock.callCount(), 0)
  } finally {
    check.close()
    newKey.fill(0)
  }
}

const input = []
for await (const item of process.stdin) input.push(item)
await run(process.argv[2], process.argv[3], Buffer.concat(input))
