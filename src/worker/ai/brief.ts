import { record, requests } from '../tasks/candidates.ts'
import type { Version } from '../../shared/writing.ts'
import { gateway, hash, type DB, type Invoke, type Job, type Payload } from './gateway.ts'
import { policy, prepare } from './policy.ts'
import { requireAllowed } from './access.ts'
import { phrase } from './phrases.ts'

// One job per authorized logical message. A flag, label or local archive can
// bump the UI revision independently of the material presented to the model.
export function contentKey(db: DB, j: Job) {
  const ref = j.sources[0]!
  const row = db
    .prepare(
      'SELECT sender,recipients_json,subject,received_at,clean_text,html,policy_json,headers_json FROM messages WHERE account_id=? AND id=? AND revision=?'
    )
    .get(j.accountId, ref.id, ref.revision)
  requireAllowed(row)
  return hash(['content/1', row])
}
export function summaries(db: DB, invoke: Invoke, clock = Date.now) {
  const engine = gateway(
    db,
    (j) => {
      const p = prepare(db, j, clock())
      const c = policy(db, j.accountId).config
      requireAllowed(c.analysis && p.model.local)
      p.input.operation = 'daily'
      p.contentKey = contentKey(db, j)
      return p
    },
    invoke
  )
  return async (ref: Version) => {
    const { accountId, id, revision } = ref
    const c = policy(db, accountId).config
    requireAllowed(c.analysis && c.automatic && c.enabled)
    const out = await engine.run({
      accountId,
      task: 'analysis',
      mode: 'automatic',
      sources: [{ id, revision }],
      target: c.native,
      model: c.model
    }).result
    if (out.kind !== 'analysis') throw Error('OUTPUT')
    const result = { ...out, source: { accountId, id, revision } }
    record(db, result)
    return result
  }
}
export function dailyFixture(input: Payload) {
  const { blockId, text } = input.blocks[0]!
  const lines = text
    .split(/\n+/)
    .map((x) => x.trim())
    .filter(Boolean)
  function request(pattern: RegExp, action: string, timeText?: string) {
    const quote = lines.find((line) => pattern.test(line))!
    return {
      type: 'request',
      actor: '收件人',
      action,
      timeText,
      uncertain: !!timeText,
      evidence: [{ blockId, quote }]
    }
  }
  const kind = 'analysis'
  if (/has been charged\.\s*No action required\./i.test(text))
    return { kind, title: '扣款成功 · 无需操作', category: '通知', bullets: [], items: [] }
  if (
    input.target === 'zh-CN' &&
    /2026-0412/.test(text) &&
    /remise de 8\s*% sur le montant TTC/i.test(text) &&
    /avant ce vendredi/.test(text) &&
    /200 cartons/.test(text) &&
    /mercredi prochain/.test(text)
  )
    return {
      kind,
      title: '核对发票折扣与发货安排',
      category: '财务与物流',
      bullets: [
        '发票 2026-0412 的 8% 折扣是否按含税总额计算？',
        '请在本周五前（avant ce vendredi）提供修正版，并确认下周三（mercredi prochain）200 箱的发货安排。'
      ],
      items: [
        request(/8\s*%/, '确认 8% 折扣的含税口径'),
        request(/avant ce vendredi/, '提供修正版发票', 'avant ce vendredi'),
        request(/200 cartons/, '确认 200 箱的发货安排', 'mercredi prochain')
      ]
    }
  if (
    input.target === 'zh-CN' &&
    /R4.*仅供复核/.test(text) &&
    /尚未获准施工/.test(text) &&
    /按 R3 施工/.test(text)
  )
    return {
      kind,
      title: 'R4 仅供复核，现场仍按 R3 施工',
      category: '工程复核',
      bullets: [
        'R4 尚未获准施工，继续按 R3 施工。',
        ...(/周五前反馈/.test(text) ? ['请在周五前反馈复核意见。'] : [])
      ],
      items: [
        ...(/请.{0,12}反馈复核意见/.test(text)
          ? [
              request(
                /请.{0,12}反馈复核意见/,
                '反馈复核意见',
                text.includes('周五前反馈') ? '周五前' : undefined
              )
            ]
          : []),
        ...requests(text).filter((i) => i.action === '确认收到 R4' || i.action.startsWith('人工确认'))
      ]
    }
  const main = lines.find((l) => l.length >= 12) ?? lines[0]!
  const title = phrase(main, input.target).slice(0, 44)
  const category = /invoice|发票|facture/i.test(text)
    ? '财务'
    : /review|复核/i.test(text)
      ? '复核'
      : '一般邮件'
  return {
    kind,
    title,
    category,
    bullets: main.length < 25 ? [] : [phrase(main, input.target).slice(0, 240)],
    items: requests(text)
  }
}
