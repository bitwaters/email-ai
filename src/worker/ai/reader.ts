import { contentKey } from './brief.ts'
import { protect } from './terms.ts'
import { languageOf, type Line } from '../../shared/parallel.ts'
import { type Version } from '../../shared/writing.ts'
import { type DB, type Invoke, gateway, type Job } from './gateway.ts'
import { policy, prepare } from './policy.ts'
import { requireAllowed } from './access.ts'
function split(s: string) {
  let lang = 'und'
  return s
    .split(/[\n\t]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((text, i) => {
      lang = languageOf(text, lang)
      return { text, lang, blockId: 'line-' + i }
    })
}
export function reader(db: DB, invoke: Invoke, clock = Date.now) {
  function resolve(j: Job) {
    const p = prepare(db, j, clock())
    const opts = policy(db, j.accountId).config
    requireAllowed(p.model.local && opts.translation && (j.mode === 'manual' || opts.autoTranslate))
    p.contentKey = contentKey(db, j)
    const lines = split(p.input.blocks[0]!.text)
    p.input.blocks = lines
      .filter((l) => l.lang !== j.target && l.lang !== 'und')
      .map(({ blockId, text }) => ({ blockId, text }))
    const row = db
      .prepare('SELECT sender,policy_json FROM messages WHERE account_id=? AND id=?')
      .get(j.accountId, j.sources[0]!.id) as { sender: string; policy_json: string }
    protect(db, p, j.accountId, {
      contact: row.sender,
      project: JSON.parse(row.policy_json).project,
      choices: j.termChoice ? [j.termChoice] : undefined
    })
    return { p, lines }
  }
  const engine = gateway(db, (j) => resolve(j).p, invoke)
  async function read(m: Version, manual = false, target?: string, intent?: string, choice?: string) {
    const prefs = policy(db, m.accountId).config
    const j: Job = {
      task: 'translation',
      sources: [{ id: m.id, revision: m.revision }],
      accountId: m.accountId,
      model: prefs.model,
      target: target ?? prefs.native,
      mode: manual ? 'manual' : 'automatic',
      intent,
      termChoice: manual ? choice : undefined
    }
    const { p, lines } = resolve(j)
    const map = new Map<string, string>()
    if (p.input.blocks.length) {
      const result = await engine.run(j).result
      if (result.kind !== 'translation') throw Error('OUTPUT')
      for (const b of result.pairs) map.set(b.blockId, b.translated)
    }
    return lines.map(({ blockId, text, lang }): Line => ({
      blockId,
      lang,
      original: text,
      translated: map.get(blockId) ?? text
    }))
  }
  return { read }
}
