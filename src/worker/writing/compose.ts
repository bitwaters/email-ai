import { enqueue } from './outbox.ts'
import { inspectSend } from './check.ts'
import { project } from './projection.ts'
import { visible } from './mime.ts'
import type { cloudDrafts } from './cloud.ts'
import type { Vault } from '../storage/database.ts'
import { attach, parts, readPart, forwarding, describe } from './parts.ts'
import { saveDraft, loadDraft, drafts } from './drafts.ts'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { composeRequest, type ComposeRequest, type DraftView } from '../../shared/writing.ts'
import { fail, profile, type Response, type Operation } from '../../shared/accounts.ts'
const key = (s: string) => s.trim().toLowerCase()
const header = (s: string) => /^<[^<>\s]+@[^<>\s]+>$/.test(s)
export function identity(db: Database.Database, id: string) {
  const row = db
    .prepare('SELECT address,profile_json,disconnected,revision FROM accounts WHERE id=?')
    .get(id) as
    { address: string; profile_json: string; disconnected: number; revision: number } | undefined
  if (!row) return
  const p = profile.parse(JSON.parse(row.profile_json))
  const identities = [...new Set([row.address, ...p.aliases].map(key))]
  return {
    ...p,
    identities,
    address: key(row.address),
    disconnected: !!row.disconnected,
    revision: row.revision
  }
}
export function create(db: Database.Database, req: ComposeRequest): DraftView | undefined {
  if (!composeRequest.safeParse(req).success) return
  const { mode, accountId, source } = req
  const sender = identity(db, accountId)
  if (!sender || sender.disconnected) return
  const draft: DraftView = {
    id: randomUUID(),
    accountId,
    revision: 0,
    mode,
    identities: sender.identities,
    attachments: [],
    parts: [],
    privateState: {},
    envelope: { identityId: sender.address, to: [], cc: [], bcc: [], subject: '' },
    editor: {
      font: 'sans-serif',
      size: '12pt',
      doc: { type: 'doc', content: [{ type: 'paragraph' }] },
      signature: sender.signature,
      quote: '',
      includeQuote: false
    }
  }
  if (!source) return draft
  const row = db
    .prepare(
      `SELECT sender,subject,headers_json,recipients_json,plain,received_at,message_id_header
 FROM messages WHERE account_id=? AND id=? AND content_state NOT IN ('removed','headers')
 AND COALESCE(json_extract(policy_json,'$.review'),'')<>'quarantine'`
    )
    .get(accountId, source.id) as
    | {
        sender: string
        subject: string
        headers_json: string
        recipients_json: string
        plain: string | null
        received_at: number
        message_id_header: string | null
      }
    | undefined
  if (!row || row.plain === null) return
  const { replyTo, references = [], inReplyTo } = JSON.parse(row.headers_json)
  const { to, cc } = JSON.parse(row.recipients_json) as { to: string[]; cc: string[] }
  const forward = mode === 'forward'
  const parent =
    !forward && row.message_id_header && header(row.message_id_header)
      ? row.message_id_header
      : undefined
  const chain: string[] = parent
    ? [
        ...(references.length ? references : [inReplyTo]).filter(
          (id: unknown) => typeof id === 'string' && header(id)
        ),
        parent
      ]
    : []
  const missing = forward
    ? (db
        .prepare(
          "SELECT filename FROM attachments WHERE account_id=? AND message_id=? AND kind='attachment' AND blob_id IS NULL"
        )
        .pluck()
        .all(accountId, source.id) as string[])
    : []
  const subject = row.subject.replace(/[\r\n\0]+/g, ' ')
  draft.original = {
    from: row.sender,
    replyTo,
    to,
    cc,
    subject,
    text: row.plain,
    missing,
    inReplyTo: parent,
    references: [...new Set(chain)]
  }
  if (forward) {
    draft.parts = forwarding(db, source).map(describe)
    draft.attachments = draft.parts.map((p) => ({ accountId, id: p.id }))
  }
  draft.source = source
  const e = draft.envelope
  const known = new Set<string>()
  for (const a of db.prepare('SELECT address,profile_json FROM accounts').all() as {
    address: string
    profile_json: string
  }[]) {
    for (const address of [a.address, ...(JSON.parse(a.profile_json).aliases ?? [])])
      known.add(key(address))
  }
  e.identityId = [...to, ...cc].map(key).find((s) => sender.identities.includes(s)) ?? sender.address
  const add = (role: 'to' | 'cc', address: string) => {
    const a = key(address)
    if (!known.has(a)) {
      known.add(a)
      e[role].push({ address: address.trim() })
    }
  }
  if (!forward) {
    if (known.has(key(row.sender))) to.forEach((a) => add('to', a))
    else if (!replyTo || key(replyTo) === key(row.sender)) add('to', row.sender)
    else {
      known.add(key(row.sender))
      known.add(key(replyTo))
    }
    if (mode === 'replyAll') {
      to.forEach((a) => add('to', a))
      cc.forEach((a) => add('cc', a))
    }
  }
  e.subject =
    (forward
      ? /^(?:fw|fwd|转发)\s*[:：]/i.test(subject)
        ? ''
        : 'Fwd: '
      : /^(?:re|回复)\s*[:：]/i.test(subject)
        ? ''
        : 'Re: ') + subject
  draft.editor.quote = [
    (forward ? '转发邮件' : '原邮件') + ' · ' + new Date(row.received_at).toISOString().slice(0, 10),
    '发件人 ' + row.sender,
    '收件人 ' + to.join(', '),
    ...(cc.length ? ['抄送 ' + cc.join(', ')] : []),
    '主题 ' + subject,
    '',
    row.plain
  ].join('\n')
  draft.editor.includeQuote = true
  return draft
}
export async function writing(
  db: Database.Database,
  vault: Vault,
  cloud: ReturnType<typeof cloudDrafts>,
  op: Extract<Operation, { kind: `composer:${string}` }>,
  authorized = false
): Promise<Response> {
  switch (op.kind) {
    case 'composer:queue': {
      const { approvalId, ...choice } = op.input
      try {
        return { ok: true, value: await enqueue(db, vault, choice, authorized) }
      } catch (e) {
        return fail(
          e instanceof Error && ['POLICY', 'AUTH', 'CONFLICT'].includes(e.message)
            ? (e.message as 'POLICY' | 'AUTH' | 'CONFLICT')
            : 'STORAGE'
        )
      }
    }
    case 'composer:check':
      return { ok: true, value: await inspectSend(db, vault, op.input.draft, op.input.strict) }
    case 'composer:preview': {
      const d = loadDraft(db, op.input)
      return d ? { ok: true, value: visible(await project(db, vault, d)) } : fail('POLICY')
    }
    case 'composer:remote': {
      const { draft, action } = op.input
      if (!identity(db, draft.accountId)) return fail('POLICY')
      if (action === 'auto' || action === 'manual') cloud.configure(draft.accountId, action === 'auto')
      try {
        const result =
          action === 'sync' || action === 'keepBoth'
            ? await cloud.sync(draft, action === 'keepBoth')
            : cloud.status(draft)
        return { ok: true, value: { jobId: randomUUID(), ...result } }
      } catch (e) {
        return fail(e instanceof Error && e.message === 'NETWORK' ? 'NETWORK' : 'STORAGE')
      }
    }
    case 'composer:attach': {
      try {
        const value = await attach(db, vault, op.input)
        await cloud.sync(value, false, true).catch(() => {})
        return { ok: true, value }
      } catch (e) {
        if (e instanceof Error && ['UNSUPPORTED', 'POLICY', 'CONFLICT'].includes(e.message))
          return fail(e.message as 'UNSUPPORTED' | 'POLICY' | 'CONFLICT')
        throw e
      }
    }
    case 'composer:picture': {
      const { draft, partId } = op.input
      const p = parts(db, draft).find((p) => p.id === partId)
      if (!p?.inline || (p.mime !== 'image/png' && p.mime !== 'image/jpeg')) return fail('POLICY')
      return {
        ok: true,
        value: { mime: p.mime, bytes: Uint8Array.from(await readPart(db, vault, draft.accountId, p)) }
      }
    }
    case 'composer:save': {
      try {
        const value = saveDraft(db, op.input)
        await cloud.sync(value, false, true).catch(() => {})
        return { ok: true, value }
      } catch (e) {
        if (
          e instanceof Error &&
          (e.message === 'CONFLICT' || e.message === 'POLICY' || e.message === 'INPUT')
        )
          return fail(e.message)
        throw e
      }
    }
    case 'composer:list':
      return {
        ok: true,
        value: drafts(db, op.input.accountIds) as import('../../shared/writing.ts').DraftList
      }
    case 'composer:get': {
      const draft = loadDraft(db, op.input)
      return draft ? { ok: true, value: draft } : fail('POLICY')
    }
    case 'composer:create': {
      const draft = create(db, op.input)
      return draft ? { ok: true, value: draft } : fail('POLICY')
    }
  }
}
