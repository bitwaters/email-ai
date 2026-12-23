import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { openDatabase } from '../src/worker/storage/database.ts'

// t.after hooks run in registration order. Later hooks may still own a
// reopened database or search index. Windows cannot remove those files until
// all handles close, and an early cleanup error would skip the remaining hooks.
const directories = new Set()
process.once('exit', () => {
  for (const dir of directories) rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
})

export const schema = (file) =>
  readFileSync(new URL('../src/worker/storage/' + file + '.sql', import.meta.url), 'utf8')
export function openCore(vault, version = 16) {
  return openDatabase(
    vault,
    'core',
    schema('core-v1'),
    undefined,
    [
      'accounts-v2',
      'locations-v3',
      'pages-v4',
      'reconcile-v5',
      'security-v6',
      'devices-v7',
      'intents-v8',
      'retention-v9',
      'rules-v10',
      'removal-v11',
      'drafts-v12',
      'outbox-v13',
      'sent-v14',
      'ai-v15',
      'todos-v16'
    ]
      .slice(0, version - 1)
      .map(schema)
  )
}
export function mailStore(t) {
  const vault = { dir: mkdtempSync(join(tmpdir(), 'relay-mail-')), key: randomBytes(32), fresh: true }
  directories.add(vault.dir)
  const db = openCore(vault)
  t.after(() => {
    if (db.open) db.close()
    vault.key.fill(0)
  })
  for (const provider of ['gmail', '163', 'graph']) {
    db.prepare(
      "INSERT INTO accounts(id,address,provider,protocol,connection_json,created_at) VALUES(?,?,?,?, '{}',0)"
    ).run(provider, provider + '@example.test', provider, provider === 'graph' ? 'graph' : 'imap_smtp')
    for (const folder of ['inbox', 'project', 'sent', 'trash']) {
      db.prepare('INSERT INTO folders VALUES(?,?,?,?,?)').run(provider, folder, folder, folder, folder)
    }
  }
  return { db, vault }
}
export const sample = {
  subject: '材料验收',
  messageIds: ['<A@example.test>'],
  from: 'wang@example.test',
  to: ['163@example.test'],
  sentAt: 1000,
  receivedAt: 2000,
  text: '王敏提到 412 号发票。',
  size: 333
}
export const where = (accountId, remoteId, folderId = 'inbox', generation = '1') => ({
  accountId,
  remoteId: String(remoteId),
  folderId,
  generation
})
