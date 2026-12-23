import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { note, type Note } from '../../shared/ai.ts'
import { hash, type DB } from './gateway.ts'
import { change, records, pick, fingerprint } from './memory.ts'
import { requireAllowed, policy } from './access.ts'
const format = z.strictObject({
  version: z.literal(1),
  address: z.string(),
  items: z.array(note).max(10000)
})
const aad = Buffer.from('Relay/Memory/1')
function address(db: DB, a: string) {
  const v = db
    .prepare('SELECT lower(address) FROM accounts WHERE id=? AND disconnected=0')
    .pluck()
    .get(a)
  requireAllowed(v)
  return hash(v)
}
export function archive(db: DB, a: string, key: Buffer) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(aad)
  const items = records(db, a).filter((n) => n.category !== 'session' && n.state === 'confirmed')
  const plain = JSON.stringify(format.parse({ version: 1, address: address(db, a), items }))
  requireAllowed(Buffer.byteLength(plain) <= 8000000)
  return {
    bytes: Buffer.concat([nonce, cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]),
    count: items.length
  }
}
export function inspectArchive(db: DB, a: string, bytes: Buffer, key: Buffer) {
  requireAllowed(bytes.length > 28 && bytes.length <= 8000028)
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAAD(aad)
  decipher.setAuthTag(bytes.subarray(-16))
  const backup = format.parse(
    JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString())
  )
  requireAllowed(backup.address === address(db, a))
  const before = fingerprint(db, a)
  const auth = policy(db, a)
  const items: Note[] = []
  const present = records(db, a)
  for (const n of backup.items) {
    if (
      n.state !== 'confirmed' ||
      n.category === 'session' ||
      (n.until && n.until <= Date.now()) ||
      auth.config.disabledMemory.includes(n.category)
    )
      continue
    if (db.prepare('SELECT 1 FROM memories WHERE id=?').get(n.id)) continue
    if (
      n.source &&
      !db
        .prepare(
          "SELECT 1 FROM messages WHERE account_id=? AND id=? AND revision=? AND content_state='complete' AND coalesce(json_extract(policy_json,'$.review'),'')!='quarantine'"
        )
        .get(a, n.source.id, n.source.revision)
    )
      continue
    if (
      [...present, ...items].some(
        (m) => m.scope === n.scope && m.name === n.name && m.category === n.category && m.text === n.text
      )
    )
      continue
    items.push(n)
  }
  const summary = {
    count: items.length,
    skipped: backup.items.length - items.length,
    planId: randomUUID()
  }
  const until = Date.now() + 60000
  let used = false
  return {
    summary,
    apply: db.transaction((account: string, planId: string) => {
      requireAllowed(
        !used &&
          until > Date.now() &&
          planId === summary.planId &&
          account === a &&
          address(db, a) === backup.address &&
          fingerprint(db, a) === before &&
          policy(db, a).revision === auth.revision
      )
      used = true
      for (const n of items)
        change(
          db,
          { accountId: a, action: 'save', item: { ...pick(n), localOnly: true } },
          false,
          'import'
        )
      return { count: summary.count, skipped: summary.skipped }
    }).immediate
  }
}
