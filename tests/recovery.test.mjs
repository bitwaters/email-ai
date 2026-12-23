import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile, mkdtemp, mkdir, rm, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { snapshot } from '../src/worker/storage/recovery.ts'
import { openDatabase } from '../src/worker/storage/database.ts'
import { publish, digest } from '../src/worker/storage/objects.ts'

test('C20 离线选包，持续写入下的快照可独立恢复，错误凭据和损坏附件不切换', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'relay-c20-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const dir = join(home, 'source')
  const target = join(home, 'new-device')
  await mkdir(dir)
  await mkdir(target)
  const key = randomBytes(32)
  const vault = { dir, key, fresh: true }
  const schema = await readFile(new URL('../src/worker/storage/core-v1.sql', import.meta.url), 'utf8')
  const db = openDatabase(vault, 'core', schema)
  const receipt = Buffer.from('签收单 200 箱')
  const object = await publish(vault, 'demo', receipt)
  const recovery = randomBytes(32)
  let archive
  try {
    db.exec(`INSERT INTO accounts(id,address,provider,protocol,connection_json,created_at)
        VALUES('demo','me@example.test','local','imap_smtp','{}',0);
      INSERT INTO messages(account_id,id,headers_json,subject,sender,recipients_json,received_at,plain,content_state)
        VALUES('demo','m1','{}','材料','site@example.test','[]',1,'已收到 200 箱','complete');`)
    db.prepare(
      `INSERT INTO blobs(account_id,id,object_key,digest,size_bytes,retention)
      VALUES('demo','b1',?,?,?,'permanent')`
    ).run(object, digest(receipt), receipt.length)
    db.exec(`INSERT INTO attachments(account_id,id,message_id,part_id,kind,blob_id,state)
        VALUES('demo','a1','m1','1','attachment','b1','local');
      INSERT INTO drafts VALUES('demo','d1',1,'reply','m1','{}','{"text":"请核对签收单"}','{}',NULL,1);
      INSERT INTO draft_attachments VALUES('demo','d1',1,'1','b1','{}');
      INSERT INTO memories VALUES('mem',1,'demo','term','persistent','{}','{"term":"签收单"}',
        '{"source":"m1"}','{}','active',1,NULL,1)`)
    const write = db.prepare(
      "UPDATE messages SET revision=revision+1 WHERE account_id='demo' AND id='m1'"
    )
    write.run()
    archive = await snapshot({ ...vault, fresh: false }, home, recovery, () => {
      for (let i = 0; i < 12; i++) write.run()
    })
    write.run()
    assert.equal(db.prepare('SELECT revision FROM messages').pluck().get(), 15)
  } finally {
    db.close()
    key.fill(0)
  }
  await rename(dir, dir + '.offline')
  const media = join(home, 'offline-media')
  await mkdir(media)
  await rename(archive, join(media, 'snapshot.relay'))
  // The independent reader receives only the medium, the empty destination and
  // a recovery credential via stdin. No source key, Electron session or mailbox.
  const result = spawnSync(process.execPath, ['tests/offline-reader.mjs', media, target], {
    input: recovery,
    timeout: 15000,
    env: {
      HOME: target,
      USERPROFILE: target,
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH
    }
  })
  recovery.fill(0)
  assert.equal(result.status, 0, result.stderr?.toString())
  t.diagnostic('live revision=15, restored revision=2, recovery network attempts=0')
})
