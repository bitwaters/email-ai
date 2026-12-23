import type Database from 'better-sqlite3'
import type { Ref } from '../../shared/messages.ts'
import type { Version } from '../../shared/writing.ts'
import { hash } from './check.ts'
import { row, view, draftOf, frozen, aggregate } from './outbox.ts'
import { visible, canonical } from './mime.ts'
import { decoded, identityStore } from '../mail/identity.ts'
import { parts, strip } from './parts.ts'
import { head, loadDraft, saveDraft } from './drafts.ts'
type DB = Database.Database
type Copy = { uid: number; mail_json: string; content_hash: string; origin: string }
type Options = { providerSaved?: boolean; failAppend?: boolean; loseAppend?: boolean; server?: DB }

export function reconcile(db: DB, ref: Ref, options: Options = {}) {
  const { accountId, id } = ref
  const server = options.server ?? db
  const r = row(db, ref)
  if (!['unknown', 'partial', 'accepted', 'failed'].includes(r.state) || r.stopped_at !== null)
    throw Error('POLICY')
  const s = view(db, ref)
  const accepted = s.results.some((a) => a.state === 'accepted' || a.state === 'bounced')
  const { provider, sent_policy } = db
    .prepare('SELECT provider,sent_policy FROM accounts WHERE id=?')
    .get(accountId) as { provider: string; sent_policy: string }
  const folder = db
    .prepare("SELECT id FROM folders WHERE account_id=? AND purpose='sent'")
    .pluck()
    .get(accountId) as string | undefined
  const policy =
    sent_policy === 'auto'
      ? provider === 'gmail' || provider === 'graph'
        ? 'provider'
        : provider === '163'
          ? 'append'
          : 'unknown'
      : sent_policy
  const set = (state: string, messageId?: string) =>
    db
      .prepare(
        'UPDATE outbox SET copy_state=?,sent_message_id=coalesce(?,sent_message_id),reviewed_at=?,revision=revision+1 WHERE account_id=? AND id=?'
      )
      .run(state, messageId ?? null, Date.now(), accountId, id)
  if (!folder || policy === 'local') {
    set('local')
    return
  }
  const get = () =>
    server
      .prepare('SELECT * FROM simulated_sent WHERE account_id=? AND send_id=?')
      .get(accountId, id) as Copy | undefined
  const p = frozen(r).content
  const contentHash = hash(p)
  try {
    let copy = get()
    if (!copy && accepted && (policy === 'append' || (policy === 'provider' && options.providerSaved))) {
      if (policy === 'append' && options.failAppend) throw Error('APPEND')
      const e = p.envelope
      const body = visible({ ...p, files: [] })
      const mail = decoded.parse({
        messageIds: [r.message_id_header],
        from: e.identityId,
        to: e.to.map(canonical),
        cc: e.cc.map(canonical),
        subject: e.subject,
        references: p.references,
        inReplyTo: p.inReplyTo,
        sentAt: r.created_at,
        receivedAt: r.created_at,
        seen: true,
        ...body,
        size: Buffer.byteLength(body.html) + p.files.reduce((a, b) => a + b.bytes, 0),
        parts: p.files.map((f) => ({
          partId: f.id,
          filename: f.name,
          mime: f.mime,
          size: f.bytes,
          cid: f.inline ? f.id + '@relay.local' : undefined
        }))
      })
      server
        .prepare(
          'INSERT OR IGNORE INTO simulated_sent(account_id,send_id,mail_json,content_hash,origin) VALUES(?,?,?,?,?)'
        )
        .run(accountId, id, JSON.stringify(mail), contentHash, policy)
      if (policy === 'append' && options.loseAppend) {
        set('unknown')
        return
      }
      copy = get()
    }
    if (!copy || copy.content_hash !== contentHash) {
      set('unknown')
      return
    }
    const mail = decoded.parse(JSON.parse(copy.mail_json))
    if (
      mail.messageIds[0] !== r.message_id_header ||
      mail.from !== p.envelope.identityId ||
      mail.sentAt !== r.created_at ||
      mail.subject !== p.envelope.subject ||
      mail.html !== visible({ ...p, files: [] }).html ||
      hash([mail.to, mail.cc]) !== hash([p.envelope.to.map(canonical), p.envelope.cc.map(canonical)])
    ) {
      set('unknown')
      return
    }
    db.transaction(() => {
      const messageId = identityStore(db).store(
        { accountId, folderId: folder, generation: '1', remoteId: String(copy!.uid) },
        mail
      )
      for (const f of parts(db, draftOf(r)))
        db.prepare(
          "UPDATE attachments SET state='available',blob_id=? WHERE account_id=? AND message_id=? AND part_id=?"
        ).run(f.blobId, accountId, messageId, f.id)
      set('saved', messageId)
    }).immediate()
  } catch {
    set('failed')
  }
}
// Only a trusted service receipt can resolve a particular person. Absence of a
// copy or a Message-ID match alone never changes an unknown result.
export function evidence(
  db: DB,
  ref: Ref,
  proof: {
    messageId: string
    from: string
    hash: string
    address: string
    at: number
    result: 'accepted' | 'bounced'
  }
) {
  const r = row(db, ref),
    p = frozen(r).content
  if (
    r.stopped_at !== null ||
    r.state === 'submitting' ||
    proof.messageId !== r.message_id_header ||
    proof.from !== p.envelope.identityId ||
    proof.hash !== hash(p) ||
    proof.at < r.created_at
  )
    throw Error('POLICY')
  db.transaction(() => {
    const wrote = db
      .prepare(
        `UPDATE outbox_recipients SET result=?,evidence_json=json_set(coalesce(evidence_json,'{}'),'$.later',json(?)) WHERE account_id=? AND send_id=? AND address=? AND result IN ('unknown',?)`
      )
      .run(
        proof.result,
        JSON.stringify(proof),
        ref.accountId,
        ref.id,
        proof.address,
        proof.result === 'bounced' ? 'accepted' : 'unknown'
      )
    if (!wrote.changes) throw Error('CONFLICT')
    db.prepare(
      'UPDATE outbox SET state=?,revision=revision+1,reviewed_at=NULL WHERE account_id=? AND id=?'
    ).run(aggregate(db, ref), ref.accountId, ref.id)
  }).immediate()
}
export function stop(db: DB, v: Version, allowed: boolean) {
  const s = view(db, v)
  if (
    !allowed ||
    !s.reviewed ||
    v.revision !== s.revision ||
    !s.results.some((a) => a.state === 'unknown') ||
    s.stoppedAt !== undefined ||
    s.state === 'submitting'
  )
    throw Error('POLICY')
  db.prepare(
    'UPDATE outbox SET stopped_at=?,revision=revision+1 WHERE account_id=? AND id=? AND revision=?'
  ).run(Date.now(), v.accountId, v.id, v.revision)
  return view(db, v)
}
export function redraft(db: DB, v: Version) {
  return db
    .transaction(() => {
      const r = row(db, v),
        d = draftOf(r)
      if (
        r.superseded ||
        v.revision !== r.revision ||
        head(db, d) !== d.revision ||
        !['accepted', 'partial', 'unknown', 'failed'].includes(r.state)
      )
        throw Error('CONFLICT')
      const old = loadDraft(db, d)!
      const saved = saveDraft(db, {
        ...strip(old),
        privateState: { ...old.privateState, priorSend: v.id }
      })
      db.prepare('UPDATE outbox SET superseded=1,revision=revision+1 WHERE account_id=? AND id=?').run(
        v.accountId,
        v.id
      )
      return loadDraft(db, saved)!
    })
    .immediate()
}

export function reviewOnConnect(db: DB, accountId: string) {
  if (!db.prepare('SELECT 1 FROM accounts WHERE id=? AND disconnected=0').get(accountId)) return
  const attention = db
    .prepare(
      `SELECT id FROM outbox WHERE account_id=? AND stopped_at IS NULL AND (state IN ('unknown','partial') OR state='accepted' AND copy_state!='saved')`
    )
    .pluck()
    .all(accountId) as string[]
  for (const id of attention) reconcile(db, { accountId, id })
}
