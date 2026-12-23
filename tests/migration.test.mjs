import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openCore } from './mail-store.mjs'
import { openDatabase } from '../src/worker/storage/database.ts'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('核心库迁移在同一事务中生效，升级中断仍能用原版重开，拒绝高版本降级', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-upgrade-'))
  const vault = { dir, key: randomBytes(32), fresh: true }
  t.after(() => {
    vault.key.fill(0)
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const schema = readFileSync(new URL('../src/worker/storage/core-v1.sql', import.meta.url), 'utf8')
  const db = openDatabase(vault, 'core', schema)
  db.prepare(
    "INSERT INTO accounts(id,address,provider,protocol,connection_json,created_at) VALUES('sample','lin@example.test','gmail','imap_smtp','{}',0)"
  ).run()
  db.close()
  vault.fresh = false
  assert.throws(
    () =>
      openDatabase(vault, 'core', schema, undefined, [
        'CREATE TABLE partial(id TEXT);',
        'SELECT * FROM missing;'
      ]),
    /missing/
  )
  const unchanged = openDatabase(vault, 'core', schema)
  try {
    assert.equal(unchanged.pragma('user_version', { simple: true }), 1)
    assert.equal(
      unchanged.prepare("SELECT name FROM sqlite_schema WHERE name='partial'").get(),
      undefined
    )
  } finally {
    unchanged.close()
  }
  const upgraded = openCore(vault)
  try {
    assert.equal(upgraded.pragma('user_version', { simple: true }), 16)
    assert.equal(upgraded.prepare('SELECT address FROM accounts').pluck().get(), 'lin@example.test')
    assert.deepEqual(upgraded.pragma('foreign_key_check'), [])
  } finally {
    upgraded.close()
  }
  assert.throws(() => openDatabase(vault, 'core', schema), /STORAGE/)
})

for (const previous of [14, 15])
  test(`v${previous} 加密库升级到 v16，旧草稿、账号与默认权限保持`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-v14-'))
    const vault = { dir, key: randomBytes(32), fresh: true }
    t.after(() => {
      vault.key.fill(0)
      rmSync(dir, { recursive: true, force: true })
    })
    const old = openCore(vault, previous)
    old.exec(
      "INSERT INTO accounts(id,address,provider,protocol,connection_json,created_at) VALUES('sample','lin@example.test','gmail','imap_smtp','{}',0);INSERT INTO drafts VALUES('sample','draft',1,'new',NULL,'{}','{}','{}',NULL,1)"
    )
    assert.equal(old.pragma('user_version', { simple: true }), previous)
    old.close()
    vault.fresh = false
    const updated = openCore(vault)
    try {
      assert.equal(updated.pragma('user_version', { simple: true }), 16)
      assert.equal(
        updated.prepare('SELECT revision FROM drafts WHERE account_id=?').pluck().get('sample'),
        1
      )
      assert.equal(updated.prepare('SELECT cloud_ai FROM accounts').pluck().get(), 0)
      assert.equal(updated.prepare('SELECT count(*) FROM ai_usage').pluck().get(), 0)
      assert.equal(updated.pragma('integrity_check', { simple: true }), 'ok')
      assert.deepEqual(updated.pragma('foreign_key_check'), [])
    } finally {
      updated.close()
    }
    assert.throws(() => openCore(vault, previous), /STORAGE/)
  })
