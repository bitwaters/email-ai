import { z } from 'zod'
import { hash, role, type DB, type Job, type Prepared, type Profile } from './gateway.ts'
const base = {
  price: { version: 'simulation/1', input: 10, output: 20 },
  version: 'mock-1',
  text: true,
  structured: true,
  usage: true,
  image: false,
  files: false,
  maxBytes: 32768,
  maxOutput: 512
}
export const profiles: Profile[] = [
  {
    ...base,
    id: 'device',
    price: { version: 'device/1', input: 0, output: 0 },
    local: true,
    structured: false,
    files: true,
    image: true,
    vector: { space: 'local/1', dimensions: 3 }
  },
  { ...base, id: 'standard', local: false, files: true },
  { ...base, id: 'plus', local: false, files: true, image: true },
  { ...base, id: 'embed', local: false, text: false, vector: { space: 'mock/1', dimensions: 3 } }
]
profiles.push({
  ...profiles[0]!,
  id: 'device-b',
  structured: true,
  vector: { space: 'local/2', dimensions: 3 }
})
export { policy, setPolicy } from './access.ts'
import { policy, requireAllowed, source, sensitive } from './access.ts'
import { preview } from './memory.ts'
export const partGrant = (account: string, ref: Job['sources'][number], data: string) =>
  hash([account, ref, hash(data)])
export function prepare(db: DB, job: Job, now = Date.now()): Prepared {
  const { accountId: account, task } = job
  const auth = policy(db, account),
    c = auth.config
  const r = role(task)
  const modelId =
    job.model ??
    (c.preset === 'local'
      ? r === 'vector'
        ? c.vectorModel
        : c.model
      : r === 'vector'
        ? 'embed'
        : r === 'vision' || (r === 'enhanced' && c.preset !== 'economy')
          ? 'plus'
          : 'standard')
  const model = profiles.find((m) => m.id === modelId)
  requireAllowed(
    model &&
      auth.active &&
      c.enabled &&
      (job.sources.length || (job.draft && model.local)) &&
      job.sources.length <= 32
  )
  requireAllowed(c.providers.includes(model.id) && (model.local || (auth.cloud && c.preset !== 'local')))
  const restrictions = [...auth.global, ...c.restrictions]
  for (const b of restrictions)
    if (
      (b.kind === 'account' && b.id === account) ||
      (b.kind === 'purpose' && b.id === task) ||
      (b.kind === 'service' && b.id === model.id)
    )
      requireAllowed(model.local && b.level === 'local')
  if (task === 'vector') requireAllowed(c.vector)
  if (job.mode === 'initial') requireAllowed(c.initial)
  const values: string[] = []
  const minimize = (s: string) => {
    if (model.local) return s
    requireAllowed(!sensitive.test(s) && !s.includes('⟦隐去'))
    return s.replace(/[\w.+-]+@[\w.-]+\.[a-z]+|\b1[3-9]\d{9}\b/gi, (m) => '⟦隐去' + values.push(m) + '⟧')
  }
  const blocks = job.sources.map((ref, i) => {
    const m = source(db, account, ref.id, ref.revision, auth, model.local)
    const important = /合同|请|复核|付款|紧急|RFI|review|urgent/i.test(m.subject + ' ' + m.clean_text)
    if (job.mode !== 'manual' && task !== 'vector') {
      requireAllowed(c.automatic && m.received_at <= now && m.received_at >= now - c.days * 86400000)
      requireAllowed(
        !/验证码|自动回复|退订|unsubscribe|out of office/i.test(m.subject + ' ' + m.clean_text)
      )
      if (c.preset === 'economy') requireAllowed(important && task !== 'translation')
    }
    const blockId = 'b' + (i + 1)
    if (ref.part) {
      const { id, form } = ref.part
      for (const b of restrictions)
        if (b.kind === 'part' && b.id === id) requireAllowed(model.local && b.level === 'local')
      const serialized = db
        .prepare(
          `SELECT a.extraction_json FROM attachments a LEFT JOIN blobs b ON b.account_id=a.account_id AND b.id=a.blob_id WHERE a.account_id=? AND a.message_id=? AND a.id=? AND a.state='available' AND (json_extract(a.extraction_json,'$.search') IS NULL OR (b.verified_at IS NOT NULL AND json_extract(a.extraction_json,'$.digest')=b.digest))`
        )
        .pluck()
        .get(account, ref.id, id)
      requireAllowed(typeof serialized === 'string')
      const data = JSON.parse(serialized)[form]
      requireAllowed(typeof data === 'string' && data.length > 0)
      requireAllowed(model.local || c.allowParts.includes(partGrant(account, ref, data)))
      if (form === 'image') requireAllowed(task === 'vision')
      return { blockId, form, text: minimize(data) }
    }
    requireAllowed(task !== 'vision')
    const body = m.clean_text.split(/\n(?:-- ?\r?\n|On .+ wrote:|发件人[:：]|>)/i)[0]!.trim()
    requireAllowed(body)
    return { blockId, text: minimize(body) }
  })
  const memory =
    ['vector', 'vision', 'backtranslation'].includes(task) || job.sources.some((r) => r.part)
      ? []
      : preview(db, account, { ...job, source: job.sources[0] }, model.local)
  const input = {
    ...(memory.length
      ? { memory: memory.map((n) => ({ category: n.category, text: minimize(n.text) })) }
      : {}),
    task,
    blocks,
    structured: model.structured,
    maxOutput: model.maxOutput,
    ...(job.target
      ? {
          target: z
            .string()
            .regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i)
            .parse(job.target)
        }
      : {}),
    ...(job.instruction ? { instruction: minimize(job.instruction) } : {}),
    ...(job.tone ? { tone: minimize(job.tone) } : {})
  }
  return {
    model,
    input,
    priority: job.mode === 'manual' ? 0 : task === 'vector' || job.mode === 'initial' ? 3 : 1,
    stamp: [auth.stamp, hash(values), memory.map((m) => [m.id, m.revision])],
    restore: (s) => s.replace(/⟦隐去(\d+)⟧/g, (v, n) => values[Number(n) - 1] ?? v)
  }
}
