import { summaries } from './brief.ts'
import { glossary } from './terms.ts'
import { reader } from './reader.ts'
import { assistant, preferences } from './assistant.ts'
import { simulated } from './simulated.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { open, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { fail, type Operation, type Response } from '../../shared/accounts.ts'
import { prefs, type Usage } from '../../shared/ai.ts'
import { config, saveLimits, totals } from './budget.ts'
import { archive, inspectArchive } from './archive.ts'
import { gateway, type DB } from './gateway.ts'
import { records, history, change } from './memory.ts'
import { profiles } from './policy.ts'
import { preview } from './memory.ts'
import { policy, setPolicy, requireAllowed } from './access.ts'
type AiOperation = Extract<Operation, { kind: `ai:${string}` | `memory:${string}` }>
export const isAI = (op: Operation): op is AiOperation =>
  op.kind.startsWith('ai:') || op.kind.startsWith('memory:')
export type Files = { file: string; key: string }
async function read(path: string, max: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    requireAllowed(stat.isFile() && stat.size > 0 && stat.size <= max)
    const bytes = Buffer.alloc(stat.size)
    const data = await file.read(bytes, 0, bytes.length, 0)
    requireAllowed(data.bytesRead === stat.size)
    return bytes
  } finally {
    await file.close()
  }
}
function usage(db: DB, accountId: string, start: number, end: number): Usage {
  const rows = db
    .prepare(
      `SELECT budget_day day,model,kind,count(*) count,sum(coalesce(cost_micro,reserved_micro)) cost,
 sum(cost_micro IS NULL) unknown FROM ai_usage WHERE account_id=? AND at>=? AND at<? GROUP BY budget_day,model,kind ORDER BY day DESC LIMIT 100`
    )
    .all(accountId, start, end) as Usage['rows']
  return { ...config(db), ...totals(db), rows }
}
export function aiService(db: DB) {
  const brief = summaries(db, simulated)
  const terms = glossary(db)
  const reading = reader(db, simulated)
  const writer = assistant(db, simulated)
  let pending: ReturnType<typeof inspectArchive> | undefined
  // Fixed payload for the budget diagnostic. It cannot read mail or activate a provider.
  const diagnostic = gateway(
    db,
    (j) => {
      const auth = policy(db, j.accountId)
      requireAllowed(auth.active)
      const model = profiles.find((v) => v.id === 'standard')!
      return {
        model,
        input: {
          task: 'analysis',
          blocks: [{ blockId: 'b1', text: '合成测试' }],
          structured: true,
          maxOutput: 80
        },
        priority: 0,
        stamp: auth.stamp
      }
    },
    async () => ({
      candidate: { kind: 'analysis', title: '检查完成', items: [], bullets: [] },
      usage: { input: 40, output: 10 }
    })
  )
  return async (op: AiOperation, confirmed = false, files?: Files): Promise<Response> => {
    try {
      if (op.kind === 'ai:limits') {
        saveLimits(db, op.input)
        return { ok: true, value: config(db).caps }
      }
      if (op.kind === 'ai:suggest') return { ok: true, value: await writer.suggest(op.input) }
      if (op.kind === 'ai:locate') return { ok: true, value: writer.locate(op.input) }
      if (op.kind === 'ai:release') return { ok: true, value: { released: writer.release(op.input) } }
      const a = op.input.accountId
      const auth = policy(db, a)
      switch (op.kind) {
        case 'ai:brief':
          return { ok: true, value: await brief(op.input) }
        case 'ai:terms':
          return { ok: true, value: terms(op.input) }
        case 'ai:read':
          return {
            ok: true,
            value: await reading.read(
              op.input,
              op.input.manual,
              op.input.target,
              op.input.intent,
              op.input.choice
            )
          }
        case 'ai:options':
          return { ok: true, value: preferences(db, a) }
        case 'ai:configure':
          return { ok: true, value: preferences(db, a, op.input.settings) }
        case 'ai:usage':
          return { ok: true, value: usage(db, a, op.input.start, op.input.end) }
        case 'ai:probe': {
          await diagnostic.run({
            task: 'analysis',
            mode: 'manual',
            accountId: a,
            sources: [],
            intent: randomUUID(),
            temporary: true
          }).result
          return { ok: true, value: { ok: true, model: 'standard' } }
        }
        case 'memory:preferences': {
          if (op.input.revision !== auth.revision) return fail('CONFLICT')
          setPolicy(db, a, op.input.prefs)
          return { ok: true, value: op.input.prefs }
        }
        case 'memory:list':
          return {
            ok: true,
            value: {
              items: records(db, a),
              revision: auth.revision,
              prefs: prefs.parse({
                memory: auth.config.memory,
                disabledMemory: auth.config.disabledMemory
              })
            }
          }
        case 'memory:history':
          return { ok: true, value: history(db, a, op.input.id) }
        case 'memory:change': {
          if (op.input.action === 'save') requireAllowed(op.input.item.localOnly)
          return { ok: true, value: change(db, op.input, confirmed) }
        }
        case 'memory:preview':
          return { ok: true, value: preview(db, a, op.input, true) }
        case 'memory:transfer': {
          requireAllowed(files)
          if (op.input.mode === 'export') {
            const key = randomBytes(32)
            try {
              const data = archive(db, a, key)
              await writeFile(files.file, data.bytes, { mode: 0o600, flag: 'wx', flush: true })
              await writeFile(files.key, key, { mode: 0o600, flag: 'wx', flush: true })
              return { ok: true, value: { count: data.count, skipped: 0 } }
            } finally {
              key.fill(0)
            }
          }
          pending = undefined
          const key = await read(files.key, 32)
          try {
            pending = inspectArchive(db, a, await read(files.file, 8000028), key)
            return { ok: true, value: pending.summary }
          } finally {
            key.fill(0)
          }
        }
        case 'memory:apply': {
          const plan = pending
          pending = undefined
          requireAllowed(confirmed && plan)
          return { ok: true, value: plan.apply(a, op.input.planId) }
        }
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : ''
      if (code === 'STALE') return fail('CONFLICT')
      if (code === 'OUTPUT' || code === 'UNSUPPORTED') return fail('UNSUPPORTED')
      if (code === 'CANCELLED' || code === 'NETWORK' || code === 'UNAVAILABLE') return fail(code)
      return fail(code === 'POLICY' || code === 'CONFLICT' || code === 'BUDGET' ? code : 'STORAGE')
    }
  }
}
