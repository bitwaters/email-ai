import { randomUUID } from 'node:crypto'
import type { Term, TermRequest, TermView } from '../../shared/language.ts'
import { term } from '../../shared/language.ts'
import { languageOf } from '../../shared/parallel.ts'
import { policy, requireAllowed, sensitive } from './access.ts'
import { hash, type DB, type Prepared } from './gateway.ts'
function list(db: DB, account: string) {
  const rows = db
    .prepare(
      "SELECT id,value_json FROM rules WHERE kind='glossary' AND (account_id IS NULL OR account_id=?) ORDER BY id"
    )
    .all(account) as { id: string; value_json: string }[]
  return rows.map((r) => ({ ...term.parse(JSON.parse(r.value_json)), id: r.id }))
}
const rejected =
  /付款|支付|收款|开户|账号|口令|密码|授权|密钥|权限|收款人|令牌|token|secret|(?:sk|key)-|bearer|iban|swift|routing|bank|payment|credential|password|https?:|localhost|(?:\d+\.){3}\d+|[<>⟦⟧]|\b\d{8,}\b/i
function safe(t: Term) {
  const text = [t.word, t.value, t.note, t.name].join(' ')
  return (
    !sensitive.test(text) &&
    !rejected.test(text) &&
    !t.word.includes('/') &&
    (t.scope === 'contact'
      ? /^[^@\s]+@[^@\s]+$/.test(t.name)
      : t.scope === 'project'
        ? !!t.name
        : !t.name)
  )
}
export function glossary(db: DB) {
  let plan: { account: string; id: string; stamp: string; add: Term[] } | undefined
  return (r: TermRequest): TermView => {
    const a = r.accountId
    requireAllowed(policy(db, a).active)
    const items = list(db, a),
      stamp = hash(items)
    if (r.action === 'preview') {
      const data = JSON.parse(r.raw)
      const rows = Array.isArray(data) ? data : [data]
      if (rows.length > 100) throw Error('INPUT')
      const add: Term[] = []
      let skipped = 0
      for (const v of rows) {
        const parsed = term.safeParse(v)
        const item = parsed.data
        if (!item || !safe(item) || [...items, ...add].some((x) => hash(term.parse(x)) === hash(item))) {
          skipped++
          continue
        }
        add.push(item)
        if (Object.keys(v).some((k) => !(k in item))) skipped++
      }
      plan = { account: a, id: randomUUID(), stamp, add }
      return { items, preview: add, skipped, planId: plan.id }
    }
    if (r.action === 'apply' || r.action === 'remove') {
      db.transaction(() => {
        let global = false
        if (r.action === 'apply') {
          const pending = plan
          requireAllowed(
            pending && pending.stamp === stamp && pending.id === r.planId && pending.account === a
          )
          global = pending.add.some((t) => t.scope === 'global')
          if (!pending.add.length) return
          plan = undefined
          for (const t of pending.add)
            db.prepare("INSERT INTO rules VALUES(?,?,'glossary','{}',?,1,1)").run(
              randomUUID(),
              t.scope === 'global' ? null : a,
              JSON.stringify(t)
            )
        } else {
          const removed = items.find((x) => x.id === r.id)
          requireAllowed(removed)
          global = removed.scope === 'global'
          db.prepare("DELETE FROM rules WHERE id=? AND kind='glossary'").run(r.id)
        }
        // Glossary changes do not invalidate daily analysis or another account's translations.
        db.prepare(
          "DELETE FROM ai_results WHERE kind IN ('translation','writing','review') AND (? OR account_id=?)"
        ).run(Number(global), a)
      }).immediate()
    }
    return { items: list(db, a), preview: [], skipped: 0 }
  }
}
export function protect(
  db: DB,
  p: Prepared,
  account: string,
  ctx: { contact?: string; project?: string; choices?: string[]; noRead?: boolean }
) {
  const auth = policy(db, account).config
  const enabled = !ctx.noRead && auth.memory && !auth.disabledMemory.includes('term')
  const terms = enabled
    ? list(db, account).filter(
        (t) =>
          t.target === p.input.target &&
          (t.scope === 'global' ||
            t.scope === 'account' ||
            (t.scope === 'contact'
              ? ctx.contact?.toLowerCase() === t.name.toLowerCase()
              : ctx.project === t.name))
      )
    : []
  const rank = (t: Term & { id: string }) =>
    ctx.choices?.includes(t.id) ? 4 : t.scope === 'global' ? 1 : t.scope === 'account' ? 2 : 3
  const map: string[] = []
  const token = (s: string) => '⟦F' + (map.push(s) - 1) + '⟧'
  const used: string[] = []
  const encode = (s: string) => {
    if (/[⟦⟧]/.test(s)) throw Error('INPUT')
    const lang = languageOf(s)
    let out = s.replace(/\/(?:bank|vat)\b|https?:\/\/[^\s<>]+/gi, token)
    for (const word of [...new Set(terms.map((t) => t.word))].sort((a, b) => b.length - a.length)) {
      if (!out.includes(word)) continue
      const matches = terms
        .filter((t) => t.word === word && (t.from === 'auto' || t.from === lang || lang === 'und'))
        .sort((a, b) => rank(b) - rank(a))
      const best = matches[0]
      if (!best) continue
      if (matches.some((x) => rank(x) === rank(best) && x.value !== best.value)) throw Error('CONFLICT')
      used.push(best.id)
      out = out
        .split(/(⟦F\d+⟧)/)
        .map((piece, i) =>
          i % 2 ? piece : piece.replaceAll(word, () => token(best.keep ? word : best.value))
        )
        .join('')
    }
    return out
  }
  for (const block of p.input.blocks) block.text = encode(block.text)
  if (p.input.instruction) p.input.instruction = encode(p.input.instruction)
  if (p.input.context) p.input.context = p.input.context.map(encode)
  p.stamp = [p.stamp, hash([used, map])]
  p.restore = (s) => s.replace(/⟦F(\d+)⟧/g, (_, i) => map[+i] ?? '')
}
