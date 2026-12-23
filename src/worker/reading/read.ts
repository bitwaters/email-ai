import { fileList } from './files.ts'
import { risks } from './risk.ts'
import type { Vault } from '../storage/database.ts'
import { readObject, digest } from '../storage/objects.ts'
import type Database from 'better-sqlite3'
import { sanitize } from './sanitize.ts'
import type { Ref, Detail } from '../../shared/messages.ts'

export async function readMessage(db: Database.Database, ref: Ref, vault: Vault) {
  const row = db
    .prepare(
      `SELECT m.* FROM messages m JOIN accounts a ON a.id=m.account_id
  WHERE m.account_id=? AND m.id=? AND m.content_state<>'removed'`
    )
    .get(ref.accountId, ref.id) as
    | {
        policy_json: string
        subject: string
        received_at: number
        sender: string
        recipients_json: string
        headers_json: string
        revision: number
        plain: string | null
        html: string | null
      }
    | undefined
  if (!row) return undefined
  const { to, cc } = JSON.parse(row.recipients_json)
  const { fromName, replyTo } = JSON.parse(row.headers_json)
  const { review, remoteGone } = JSON.parse(row.policy_json)
  const previous = fromName
    ? (db
        .prepare(
          `SELECT sender FROM messages WHERE account_id=? AND received_at<? AND json_extract(headers_json,'$.fromName')=? ORDER BY received_at DESC LIMIT 1`
        )
        .pluck()
        .get(ref.accountId, row.received_at, fromName) as string | undefined)
    : undefined
  const findings = risks({
    from: row.sender,
    label: fromName,
    subject: row.subject,
    text: row.plain ?? '',
    replyTo,
    previous
  })
  if (previous && previous !== row.sender)
    findings.push('上次发件地址为 ' + previous + '，本次为 ' + row.sender)
  if (remoteGone) findings.push('远端已删除，当前为本机保留副本')
  if (review === 'reviewed') findings.unshift('已标记误报，附件与链接保护仍生效')
  if (review === 'quarantine') findings.unshift('已隔离，正文和附件预览已暂停')
  const flags = db
    .prepare(`SELECT flags_json FROM message_locations WHERE account_id=? AND message_id=? AND active=1`)
    .pluck()
    .all(ref.accountId, ref.id)
    .map((s) => JSON.parse(String(s)))
  const attachmentCount = Number(
    db
      .prepare(
        "SELECT count(*) FROM attachments WHERE account_id=? AND message_id=? AND kind='attachment'"
      )
      .pluck()
      .get(ref.accountId, ref.id)
  )
  const detail: Detail = {
    ...ref,
    subject: row.subject,
    revision: row.revision,
    time: row.received_at,
    from: { address: row.sender, label: fromName },
    to: to.map((address: string) => ({ address })),
    cc: cc.map((address: string) => ({ address })),
    unread: flags.some((f) => !f.seen),
    flagged: flags.some((f) => f.starred),
    attachmentCount,
    renderTicket: '',
    blocks: [{ blockId: 'body', text: row.plain ?? '正文尚未下载' }],
    files: fileList(db, ref),
    ...(replyTo ? { replyTo: { address: replyTo } } : {}),
    warnings: findings
  }
  if (review === 'quarantine') return sanitize({ ...detail, blocks: [] }, '<p>此邮件已隔离。</p>', [])
  const escaped = detail.blocks[0]!.text.replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  const inline: Parameters<typeof sanitize>[2] = []
  const parts = db
    .prepare(
      `SELECT a.part_id,a.cid,a.mime,b.object_key,b.size_bytes,b.digest
    FROM attachments a JOIN blobs b ON a.account_id=b.account_id AND a.blob_id=b.id
    WHERE a.account_id=? AND a.message_id=? AND a.kind='inline' AND a.mime='image/png'
    AND b.verified_at IS NOT NULL AND b.size_bytes BETWEEN 1 AND 4194304
    AND a.cid IS NOT NULL AND a.state='available' LIMIT 32`
    )
    .all(ref.accountId, ref.id) as {
    part_id: string
    cid: string
    mime: string
    object_key: string
    size_bytes: number
    digest: string
  }[]
  let total = 0
  for (const part of parts) {
    if (total + part.size_bytes > 8 * 1024 * 1024) continue
    try {
      const bytes = await readObject(vault, ref.accountId, part.object_key)
      if (bytes.length !== part.size_bytes || digest(bytes) !== part.digest) continue
      total += bytes.length
      inline.push({ ...ref, partId: part.part_id, cid: part.cid, mime: part.mime, bytes })
    } catch {
      // A missing or corrupt part never makes the rest of the message unreadable.
    }
  }
  return sanitize(detail, row.html || '<pre>' + escaped + '</pre>', inline)
}

// Invoked only from the explicit local isolation probe.
export function probeBody(message: Detail) {
  const source = `<p>通关通知 AWB 8829104</p>
 <script>document.title='unsafe';parent.mailApi.accounts.list()</script>
 <style>body{background:url(https://tracker.example.test/pixel)}</style>
 <iframe src="https://tracker.example.test"></iframe><object data="file:///example"></object>
 <form action="https://tracker.example.test/send"><input autofocus></form>
 <meta http-equiv="refresh" content="0;url=https://tracker.example.test">
 <img src="https://tracker.example.test/remote" onerror="alert(1)" alt="追踪图片">
 <img src="cid:logo" alt="内嵌图"><img src="cid:foreign" alt="越权图片">
 <a href="https://check.example.test/notice">https://delivery.example.test</a>
 <a href="file:///example">本地链接</a>`
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
  const image = {
    accountId: message.accountId,
    id: message.id,
    partId: '1',
    mime: 'image/png',
    cid: 'logo',
    bytes: pixel
  }
  return sanitize({ ...message, subject: '通关通知', blocks: [] }, source, [
    image,
    { ...image, accountId: 'other', cid: 'foreign' }
  ])
}
