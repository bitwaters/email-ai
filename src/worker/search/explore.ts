import { timeline } from './timeline.ts'
import { errors, fail, type Operation, type Response } from '../../shared/accounts.ts'
import { searchOutput, type Hit } from '../../shared/search.ts'
import { policy, source, requireAllowed } from '../ai/access.ts'
import type { DB } from '../ai/gateway.ts'
import { glossary } from '../ai/terms.ts'
import { parse, type localSearch } from '../storage/local-search.ts'
import type { vectors } from './vectors.ts'
type Call = Extract<
  Operation,
  {
    kind:
      | 'search:estimate'
      | 'search:manage'
      | 'search:more'
      | 'search:parts'
      | 'search:preview'
      | 'search:timeline'
  }
>
export function fuse(groups: Hit[][], limit: number) {
  const scores = new Map<string, { hit: Hit; score: number }>()
  for (const group of groups)
    group.forEach((h, i) => {
      const id = h.source.accountId + ':' + h.source.id
      const entry = scores.get(id) ?? { hit: h, score: 0 }
      entry.score += 1 / (61 + i)
      scores.set(id, entry)
    })
  return [...scores.values()]
    .sort((a, b) => Number(b.hit.exact) - Number(a.hit.exact) || b.score - a.score)
    .slice(0, limit)
    .map((x) => x.hit)
}
export function explore(db: DB, local: ReturnType<typeof localSearch>, vec: ReturnType<typeof vectors>) {
  const story = timeline(db, local)
  let latest = ''
  return async (op: Call, authorized = false): Promise<Response> => {
    try {
      if (op.kind === 'search:parts') {
        const a = op.input.accountId,
          auth = policy(db, a)
        requireAllowed(auth.active && auth.config.enabled)
        const data = db
          .prepare(
            `SELECT f.id,f.filename name,m.id mid,m.revision FROM attachments f JOIN messages m ON m.account_id=f.account_id AND m.id=f.message_id WHERE f.account_id=? AND f.state='available' AND json_extract(f.extraction_json,'$.search.status')='已索引' LIMIT 500`
          )
          .all(a) as { id: string; name: string; mid: string; revision: number }[]
        return {
          ok: true,
          value: data.flatMap(({ id, name, mid, revision }) => {
            try {
              source(db, a, mid, revision, auth, true)
              return [{ id, name }]
            } catch {
              return []
            }
          })
        }
      }
      if (op.kind === 'search:preview') return { ok: true, value: story.preview(op.input) }
      if (op.kind === 'search:timeline') return { ok: true, value: story.build(op.input.planId) }
      if (op.kind === 'search:estimate') return { ok: true, value: await vec.estimate(op.input) }
      if (op.kind === 'search:manage') return { ok: true, value: vec.manage(op.input, authorized) }
      const q = op.input
      const { rest, filters, keys, phrases, commitment } = parse(q)
      latest = q.queryId
      const base = await local.dispatch({ kind: 'search:query', input: q })
      if (
        !base.ok ||
        commitment ||
        !rest ||
        keys.size ||
        phrases.length ||
        Number(q.cursor ?? 0) > 0 ||
        /\d|@|\.[a-z]{2,5}$/i.test(rest)
      )
        return base
      if (latest !== q.queryId) return fail('CANCELLED')
      const direct = searchOutput.parse(base.value)
      const semantic: ReturnType<typeof vec.nearest> = []
      const terms: Hit[] = []
      for (const a of new Set(q.accountIds)) {
        const profile = db.prepare('SELECT address,provider FROM accounts WHERE id=?').get(a) as {
          address: string
          provider: string
        }
        if (
          filters.account &&
          ![a, profile.address, profile.provider].some(
            (s) => s.toLowerCase() === filters.account!.toLowerCase()
          )
        )
          continue
        const auth = policy(db, a)
        if (
          !auth.config.enabled ||
          !auth.active ||
          [...auth.global, ...auth.config.restrictions].some(
            (r) => r.kind === 'purpose' && r.id === 'search' && r.level === 'deny'
          )
        )
          continue
        const c = auth.config
        if (c.memory && !c.disabledMemory.includes('term')) {
          const words = glossary(db)({ action: 'list', accountId: a })
            .items.filter(
              (w) =>
                ['account', 'global'].includes(w.scope) &&
                [w.value, w.word].some((s) => s.toLowerCase() === rest.toLowerCase())
            )
            .slice(0, 4)
          for (const term of words) {
            const synonym = term.word.toLowerCase() === rest.toLowerCase() ? term.value : term.word
            if (!synonym || /["\n:]/.test(synonym)) continue
            const text = [
              ...Object.entries(filters).map(([k, v]) => k + ':"' + v + '"'),
              '"' + synonym + '"'
            ].join(' ')
            const r = await local.dispatch({
              kind: 'search:query',
              input: { ...q, text, accountIds: [a] }
            })
            if (r.ok)
              for (const h of searchOutput.parse(r.value).items) {
                try {
                  source(db, a, h.source.id, h.source.revision, policy(db, a), true)
                  terms.push({ ...h, field: '术语 · ' + h.field })
                } catch {
                  /* revoked */
                }
              }
          }
        }
        if (latest !== q.queryId) return fail('CANCELLED')
        try {
          semantic.push(...vec.nearest(a, rest, q.localOnly))
        } catch {
          /* Local first screen remains usable if a model or derived index is unavailable. */
        }
      }
      const filtered = local.filter(
        q,
        semantic.sort((a, b) => b.score - a.score)
      )
      const groups = [direct.items, terms, filtered.ok ? searchOutput.parse(filtered.value).items : []]
      const items = fuse(groups, q.limit ?? 80).filter(
        ({ source: m }) => local.data(m.accountId, m.id)?.source.revision === m.revision
      )
      return { ok: true, value: { ...direct, items } }
    } catch (e) {
      const code = e instanceof Error ? e.message : ''
      return fail(Object.hasOwn(errors, code) ? (code as keyof typeof errors) : 'STORAGE')
    }
  }
}
