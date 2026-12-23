import { compare } from '../../shared/proof.ts'
import { omissions } from '../../shared/intent.ts'
import { policy } from '../ai/access.ts'
import { hasProposal } from '../ai/assistant.ts'
import { randomUUID, createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { Version, Risk, Decision } from '../../shared/writing.ts'
import type { Vault } from '../storage/database.ts'
import { identity } from './compose.ts'
import { loadDraft, head } from './drafts.ts'
import { project, type Projection } from './projection.ts'
import { visible, targets } from './mime.ts'
type DB = Database.Database
export const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
export function context(db: DB, id: string) {
  const profile = identity(db, id)
  const row = db
    .prepare(
      `SELECT a.provider,a.protocol,a.secret_ref,a.connection_json,c.capabilities_json FROM accounts a LEFT JOIN account_capabilities c ON c.account_id=a.id WHERE a.id=?`
    )
    .get(id) as
    | {
        provider: string
        protocol: string
        secret_ref: string
        connection_json: string
        capabilities_json: string
      }
    | undefined
  if (
    !row ||
    !profile ||
    profile.disconnected ||
    !row.capabilities_json ||
    JSON.parse(row.capabilities_json).send !== '通过' ||
    !['gmail', '163', 'custom', 'graph'].includes(row.provider)
  )
    throw Error('AUTH')
  const rules = db
    .prepare(
      "SELECT id,value_json,revision FROM rules WHERE kind='send_protection' AND enabled=1 AND (account_id=? OR account_id IS NULL) ORDER BY id"
    )
    .all(id) as { value_json: string }[]
  return {
    profile,
    provider: row.provider,
    strict: rules.some((r) => JSON.parse(r.value_json).strict === true),
    stamp: hash([profile, row, rules, 'local-risk-v1'])
  }
}
export function assess(db: DB, draft: Version, p: Projection, strict: boolean) {
  const { profile, stamp, strict: required } = context(db, draft.accountId)
  const language = policy(db, draft.accountId).config
  strict ||= required || (language.enabled && language.strict)
  const d = loadDraft(db, draft)!
  const risks: Risk[] = []
  function warn(reason: string, blocking = false, field = '正文') {
    risks.push({ reason, blocking, field, level: blocking ? 'high' : 'warning' })
  }
  if (hasProposal(db, draft)) warn('正在生成或有待选建议，请先采用或取消', true)
  const e = p.envelope
  const baseline = d.privateState.proofSource
  if (typeof baseline === 'string' && baseline) {
    const bodyText = (n: Projection['doc']): string => n.text ?? n.content?.map(bodyText).join('') ?? ''
    const value = bodyText(p.doc)
    for (const issue of compare(baseline, value)) warn(issue, strict && !issue.includes('相对日期'))
    if (d.original && d.mode !== 'forward')
      for (const q of omissions(d.original.text, value)) warn('可能漏答 · ' + q, false)
  }
  if (d.privateState.priorSend) warn('另发可能造成重复，请先核对原任务和收件人')
  if (!profile.identities.includes(e.identityId)) warn('发件身份已变更', true, '发件人')
  let list: ReturnType<typeof targets> = []
  try {
    list = targets(p)
  } catch {
    warn('请填写有效且不重复的收件地址', true, '收件人')
  }
  if (list.some((a) => !/\.(?:example|test|invalid)$/i.test(a.address)))
    warn('本地模拟仅限测试域名，如 name@example.test', true, '收件人')
  const external = list.some((a) => a.address.split('@')[1] !== e.identityId.split('@')[1])
  if (external) warn('包含不同域名的收件人，请核对完整地址', false, '收件人')
  if (!e.subject.trim()) warn('主题为空', false, '主题')
  if (e.subject.length > 998 || /[\p{Cf}\p{Cc}]/u.test(e.subject))
    warn('请缩短主题或移除控制字符', true, '主题')
  const body = visible({ ...p, signature: '', quote: '' }).text
  const all = [e.subject, body, p.signature, p.quote, ...p.files.map((f) => f.name)].join('\n')
  if (/密码|账号变更|银行|付款|机密|保密|身份证|敏感|password|confidential|iban|secret/i.test(all))
    warn('含敏感资料，请核实对象和内容', strict || external)
  if (
    /(?:附件|附上|见附|随信|attach(?:ed|ment|ing)?|enclos(?:ed|ure)|ci-joint|pièce jointe|adjunt[oa]|anbei|anhang|添付|첨부)/i.test(
      body + ' ' + e.subject
    ) &&
    !p.files.some((f) => !f.inline)
  )
    warn('提到附件但未添加普通附件', strict, '附件')
  if (d.original?.missing.length) warn('原信有附件未能转发', false, '附件')
  if (d.original && d.mode !== 'forward') {
    const o = d.original
    if (o.replyTo && o.replyTo !== o.from)
      warn('异常 Reply-To，请核实回复地址 ' + o.replyTo, false, '收件人')
    if (!list.some((t) => t.address === o.from || t.address === o.replyTo))
      warn('未包含原发件人或其回复地址', false, '收件人')
    if (
      d.mode === 'replyAll' &&
      [...o.to, ...o.cc].some(
        (a) =>
          !profile.identities.includes(a.toLowerCase()) &&
          !list.some((t) => t.address.toLowerCase() === a.toLowerCase())
      )
    )
      warn('请核对全部回复是否遗漏参与人', false, '收件人')
  }
  if (draft.revision > 1) {
    const prev = loadDraft(db, { ...draft, revision: draft.revision - 1 })
    if (
      prev &&
      (JSON.stringify(prev.envelope) !== JSON.stringify(d.envelope) ||
        JSON.stringify(prev.attachments) !== JSON.stringify(d.attachments) ||
        JSON.stringify(JSON.stringify(prev.editor.doc).match(/\d+(?:\.\d+)?/g)) !==
          JSON.stringify(JSON.stringify(d.editor.doc).match(/\d+(?:\.\d+)?/g)))
    )
      warn('与上一版相比，地址、主题、附件或数字有变，请复核')
  }
  const detail = [
    '账号 ' + profile.address + ' · v' + draft.revision,
    '发件人 ' + e.identityId,
    '主题 ' + (e.subject || '（空）'),
    ...list.map((r) => ({ to: '收件人 ', cc: '抄送 ', bcc: '密送 ' })[r.role] + r.address),
    ...p.files.map((f) => (f.inline ? '图片 ' : '附件 ') + f.name + ' · ' + f.bytes + ' B'),
    ...risks.map((r) => '⚠ ' + r.reason)
  ].join('\n')
  return { risks, detail, stamp, digest: hash([draft, p, risks, strict, stamp]), strict }
}
type RecordCheck = { strict: boolean; digest: string; expires: number }
const held = new WeakMap<DB, Map<string, RecordCheck>>()
export async function inspectSend(db: DB, vault: Vault, draft: Version, strict: boolean) {
  const d = loadDraft(db, draft)
  if (!d) throw Error('POLICY')
  const p = await project(db, vault, d)
  if (head(db, draft) !== draft.revision) throw Error('CONFLICT')
  const { risks, detail, digest } = assess(db, draft, p, strict)
  const checkId = randomUUID()
  let map = held.get(db)
  if (!map) held.set(db, (map = new Map()))
  for (const [id, item] of map) if (item.expires < Date.now() || map.size >= 32) map.delete(id)
  if (!risks.some((r) => r.blocking)) map.set(checkId, { strict, digest, expires: Date.now() + 120000 })
  return { checkId, detail, risks }
}
export function redeem(db: DB, choice: Decision, p: Projection) {
  const ticket = held.get(db)?.get(choice.checkId)
  if (!ticket || ticket.expires <= Date.now() || head(db, choice.draft) !== choice.draft.revision)
    throw Error('CONFLICT')
  const current = assess(db, choice.draft, p, ticket.strict)
  if (current.digest !== ticket.digest || current.risks.some((r) => r.blocking)) throw Error('POLICY')
  held.get(db)!.delete(choice.checkId)
  return current
}
