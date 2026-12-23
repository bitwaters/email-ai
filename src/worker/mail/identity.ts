import { createHash, randomUUIDv7 } from 'node:crypto'
import type Database from 'better-sqlite3'
import { z } from 'zod'

const key = z.string().min(1).max(1024)
export const location = z.strictObject({
  accountId: key,
  folderId: key,
  generation: key,
  remoteId: key
})
const addresses = z.array(z.email()).max(1000)
const part = z.strictObject({
  partId: key,
  filename: z.string().max(1024),
  size: z.int().nonnegative(),
  mime: key,
  cid: key.optional()
})
// Input is a decoded message, never an untrusted SQL key from a renderer.
export const decoded = z
  .strictObject({
    gmailId: z
      .string()
      .regex(/^[1-9]\d{0,19}$/)
      .optional(),
    immutableId: key.optional(),
    messageIds: z.array(key).max(32).default([]),
    references: z.array(key).max(100).default([]),
    inReplyTo: key.optional(),
    subject: z.string().max(16384),
    from: z.email(),
    fromName: z.string().max(512).optional(),
    to: addresses,
    cc: addresses.default([]),
    replyTo: z.email().optional(),
    sentAt: z.int().nonnegative().optional(),
    receivedAt: z.int().nonnegative(),
    size: z.int().nonnegative(),
    text: z.string(),
    html: z.string().optional(),
    parts: z.array(part).max(500).default([]),
    seen: z.boolean().default(false),
    starred: z.boolean().default(false),
    version: key.optional()
  })
  .refine(
    (m) => !(m.gmailId && m.immutableId) && new Set(m.parts.map((p) => p.partId)).size === m.parts.length
  )
export type MailRecord = z.output<typeof decoded>
export type Location = z.output<typeof location>
type Identity = { id: string; provider_key: string | null; fingerprint: string }
type ThreadMatch = { thread_id: string; sender: string; recipients_json: string }
const prefix = /^(?:(?:re|fw|fwd|rép|tr|回复|答复|转发)(?:\[\d+\])?\s*[:：]\s*)+/iu
const headerId = (id: string) => /^<[^<>\s]+@[^<>\s]+>$/.test(id)
const month = 30 * 86400000

export function mailFingerprint(m: MailRecord) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        m.messageIds,
        m.references,
        m.inReplyTo,
        m.subject,
        m.from,
        m.to,
        m.cc,
        m.replyTo,
        m.sentAt,
        m.size,
        m.text,
        m.html,
        m.parts
      ])
    )
    .digest('hex')
}
export class MailConflict extends Error {}

export type MoveProof = (where: Location) => Location[]
export function identityStore(db: Database.Database, prior?: MoveProof) {
  const owner =
    db.prepare(`SELECT a.address,a.provider,a.storage,a.protocol,a.profile_json FROM accounts a
  JOIN folders f ON a.id=f.account_id WHERE a.id=? AND f.id=? AND a.disconnected=0`)
  const byHeader = db.prepare(
    'SELECT thread_id FROM messages WHERE account_id=? AND message_id_header=? LIMIT 2'
  )
  const similar =
    db.prepare(`SELECT m.thread_id,m.sender,m.recipients_json FROM threads t JOIN messages m
   ON m.account_id=t.account_id AND m.thread_id=t.id
   WHERE t.account_id=? AND t.subject_key=? AND m.received_at BETWEEN ? AND ? LIMIT 101`)
  const createThread = db.prepare(
    'INSERT INTO threads(account_id,id,subject_key,updated_at) VALUES(?,?,?,?)'
  )
  const touchThread = db.prepare(
    'UPDATE threads SET updated_at=max(updated_at,?) WHERE account_id=? AND id=?'
  )
  function thread(account: string, m: MailRecord, own: Set<string>) {
    const title = m.subject.normalize('NFKC').trim()
    const subject = title.replace(prefix, '').replace(/\s+/g, ' ').toLowerCase()
    const links = [
      ...new Set(
        [m.inReplyTo, ...m.references.slice().reverse()].filter((v): v is string => !!v && headerId(v))
      )
    ]
    let id: string | undefined
    for (const link of links) {
      const matches = byHeader.all(account, link) as { thread_id: string }[]
      if (matches.length === 1) {
        id = matches[0]!.thread_id
        break
      }
    }
    // A fallback needs a reply marker, a shared external participant and
    // exactly one candidate thread. A bare subject is never sufficient.
    if (!id && !links.length && subject && prefix.test(title)) {
      const people = new Set([m.from, ...m.to, ...m.cc].filter((p) => !own.has(p)))
      const matches = similar.all(
        account,
        subject,
        m.receivedAt - month,
        m.receivedAt + month
      ) as ThreadMatch[]
      if (matches.length <= 100) {
        const candidates = new Set<string>()
        for (const row of matches) {
          const { to, cc } = JSON.parse(row.recipients_json)
          if ([row.sender, ...to, ...cc].some((p) => people.has(p))) candidates.add(row.thread_id)
        }
        if (candidates.size === 1) id = [...candidates][0]
      }
    }
    if (id) touchThread.run(m.receivedAt, account, id)
    else {
      id = randomUUIDv7()
      createThread.run(account, id, subject, m.receivedAt)
    }
    return id
  }
  const exact =
    db.prepare(`SELECT m.id,m.provider_key,m.fingerprint FROM message_locations l JOIN messages m
  ON l.account_id=m.account_id AND l.message_id=m.id WHERE l.account_id=? AND l.folder_id=? AND l.generation=? AND l.remote_id=?`)
  const stable = db.prepare(
    'SELECT id,provider_key,fingerprint FROM messages WHERE account_id=? AND provider_key=?'
  )
  const candidates = db.prepare(`SELECT m.id,m.provider_key,m.fingerprint FROM messages m
  WHERE m.account_id=? AND m.fingerprint=? AND m.message_id_header=? AND m.provider_key IS NULL
  AND NOT EXISTS(SELECT 1 FROM message_locations l WHERE l.account_id=m.account_id AND l.message_id=m.id
   AND l.folder_id=? AND l.generation=? AND l.active=1) LIMIT 2`)
  const insert = db.prepare(`INSERT INTO messages(account_id,id,thread_id,provider_key,message_id_header,
 headers_json,subject,sender,recipients_json,sent_at,received_at,html,plain,clean_text,fingerprint,content_state)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  const attachment =
    db.prepare(`INSERT INTO attachments(account_id,id,message_id,part_id,kind,filename,mime,cid,size_bytes,state)
 VALUES(?,?,?,?,?,?,?,?,?,'remote')`)
  const change = db.prepare(
    "INSERT INTO index_changes(account_id,object_key,revision,op) VALUES(?,?,1,'upsert')"
  )
  const place = db.prepare(`INSERT INTO message_locations VALUES(?,?,?,?,?,?,?,1)
 ON CONFLICT(account_id,folder_id,generation,remote_id) DO UPDATE
 SET flags_json=excluded.flags_json,remote_version=excluded.remote_version,active=1`)

  function bind(accountId: string, folderId: string) {
    const a = owner.get(accountId, folderId) as
      | { address: string; provider: string; storage: string; protocol: string; profile_json: string }
      | undefined
    if (!a) throw Error('POLICY')
    const own = new Set<string>([a.address, ...(JSON.parse(a.profile_json).aliases ?? [])])
    return (where: Location, m: MailRecord) => {
      if (!db.inTransaction || where.accountId !== accountId || where.folderId !== folderId)
        throw Error('POLICY')
      const { generation, remoteId } = where
      if (
        (m.gmailId && a.provider !== 'gmail') ||
        (m.immutableId && a.protocol !== 'graph') ||
        (a.protocol === 'graph' && (!m.immutableId || remoteId !== m.immutableId))
      )
        throw new MailConflict('IDENTITY')
      if (
        a.protocol === 'imap_smtp' &&
        [generation, remoteId].some((n) => !/^[1-9]\d{0,9}$/.test(n) || Number(n) > 4294967295)
      )
        throw new MailConflict('UID')
      const providerKey = m.gmailId
        ? 'gmail:' + m.gmailId
        : m.immutableId
          ? 'graph:' + m.immutableId
          : null
      const header = m.messageIds.length === 1 && headerId(m.messageIds[0]!) ? m.messageIds[0]! : null
      const fingerprint = mailFingerprint(m)
      const position = [accountId, folderId, generation, remoteId]
      let known = exact.get(...position) as Identity | undefined
      // Only a trusted provider mapping may link a changed UID with a prior
      // location. The normal fingerprint and provider-key checks still apply.
      if (!known && prior) {
        for (const old of prior(where)) {
          if (old.accountId !== accountId) throw new MailConflict('IDENTITY')
          const match = exact.get(accountId, old.folderId, old.generation, old.remoteId) as
            Identity | undefined
          if (match && known && match.id !== known.id) throw new MailConflict('IDENTITY')
          if (match) known = match
        }
      }
      if (!known && providerKey) known = stable.get(accountId, providerKey) as Identity | undefined
      if (!known && !providerKey && header && m.sentAt && m.size && !m.parts.length) {
        const matches = candidates.all(
          accountId,
          fingerprint,
          header,
          folderId,
          generation
        ) as Identity[]
        if (matches.length === 1) known = matches[0]
      }
      if (known && (known.fingerprint !== fingerprint || known.provider_key !== providerKey))
        throw new MailConflict('IDENTITY')
      const id = known?.id ?? randomUUIDv7()
      if (!known) {
        const threadId = thread(accountId, m, own)
        const headers = {
          version: 1,
          ids: m.messageIds,
          references: m.references,
          inReplyTo: m.inReplyTo,
          fromName: m.fromName,
          replyTo: m.replyTo,
          size: m.size
        }
        const limited = a.storage === 'economy' && m.receivedAt < Date.now() - 30 * 86400000
        insert.run(
          accountId,
          id,
          threadId,
          providerKey,
          header,
          JSON.stringify(headers),
          m.subject,
          m.from,
          JSON.stringify({ version: 1, to: m.to, cc: m.cc }),
          m.sentAt ?? null,
          m.receivedAt,
          limited ? null : (m.html ?? null),
          limited ? null : m.text,
          limited ? null : m.text,
          fingerprint,
          limited ? 'headers' : 'complete'
        )
        for (const part of m.parts)
          attachment.run(
            accountId,
            randomUUIDv7(),
            id,
            part.partId,
            part.cid ? 'inline' : 'attachment',
            part.filename,
            part.mime,
            part.cid ?? null,
            part.size
          )
        change.run(accountId, id)
      }
      place.run(
        ...position,
        id,
        JSON.stringify({ version: 1, seen: m.seen, starred: m.starred }),
        m.version ?? null
      )
      return id
    }
  }
  return {
    bind,
    store: db.transaction((where: Location, input: unknown) => {
      const loc = location.parse(where)
      return bind(loc.accountId, loc.folderId)(loc, decoded.parse(input))
    })
  }
}
