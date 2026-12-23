import { randomUUID } from 'node:crypto'
import { statfsSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import type { Range, Estimate } from '../../shared/search.ts'
import { hash, type DB, type Prepared, type Job } from '../ai/gateway.ts'
import { policy, requireAllowed, source, sensitive } from '../ai/access.ts'
import { profiles, partGrant } from '../ai/policy.ts'
import { config, totals, estimate } from '../ai/budget.ts'
import type { Vault } from '../storage/database.ts'

export const dimensions = { device: 256, 'device-b': 384, embed: 512 }
export const space = (id: Range['model']) => [id, 'lexical-1', dimensions[id], 'unit'].join('/')
export type Plan = { options: Range; stamp: string; until: number; refs: Ref[]; quote: Estimate }
type Ref = { id: string; revision: number; fingerprint: string }
type Auth = ReturnType<typeof policy>
export function permission(auth: Auth, id: Range['model']) {
  const c = auth.config
  const model = profiles.find((m) => m.id === id)!
  requireAllowed(
    auth.active &&
      c.enabled &&
      c.providers.includes(id) &&
      (model.local || (auth.cloud && c.preset !== 'local'))
  )
  for (const r of [...auth.global, ...c.restrictions])
    if (
      (r.kind === 'purpose' && ['vector', 'search'].includes(r.id)) ||
      (r.kind === 'service' && r.id === id)
    )
      requireAllowed(model.local && r.level === 'local')
  return model
}
export function split(text: string) {
  const clean = text
    .split(/(?:^|\n)(?:-- ?\r?\n|On .+ wrote:|发件人[:：]|>|-----Original Message-----)/i)[0]!
    .trim()
  return clean.match(/[\s\S]{1,800}(?:\n|$)|[\s\S]{1,800}/gu) ?? []
}
export function material(core: DB, opt: Range, auth: Auth, ref: Pick<Ref, 'id' | 'revision'>) {
  const { accountId: a, mode, model: id } = opt
  const model = permission(auth, id)
  const row = source(core, a, ref.id, ref.revision, auth, model.local)
  const title = row.subject.trim()
  const raw = split(row.clean_text)
  const body =
    mode === 'economy'
      ? title
        ? []
        : raw.slice(0, 1)
      : mode === 'balanced' && raw.length > 1 && !/复核|合同|施工|RFI|review|urgent/i.test(title)
        ? raw.slice(0, 1)
        : raw
  const pieces = split([title, ...body].join('\n')).map((text, i) => ({
    text,
    part: 'body',
    ordinal: i,
    locator: '正文'
  }))
  if (opt.parts !== 'demand') {
    const parts = core
      .prepare(
        `SELECT a.id,a.filename,a.extraction_json FROM attachments a JOIN blobs b ON b.account_id=a.account_id AND b.id=a.blob_id WHERE a.account_id=? AND a.message_id=? AND a.kind='attachment' AND a.state='available' AND b.verified_at IS NOT NULL AND b.digest=json_extract(a.extraction_json,'$.digest') ORDER BY a.id`
      )
      .all(a, ref.id) as { id: string; filename: string; extraction_json: string }[]
    for (const p of parts) {
      if (opt.parts === 'selected' && !opt.selected?.includes(p.id)) continue
      if (
        [...auth.global, ...auth.config.restrictions].some(
          (r) => r.kind === 'part' && r.id === p.id && (r.level === 'deny' || !model.local)
        )
      )
        continue
      const cache = JSON.parse(p.extraction_json)
      const grant = partGrant(
        a,
        { id: ref.id, revision: ref.revision, part: { id: p.id, form: 'fragment' } },
        cache.fragment ?? ''
      )
      if (
        !model.local &&
        (!cache.fragment || sensitive.test(cache.fragment) || !auth.config.allowParts.includes(grant))
      )
        continue
      const blocks: { text: string; locator: string }[] = cache.search?.blocks ?? []
      let ordinal = 0
      for (const b of blocks) {
        const value = model.local ? b.text : cache.fragment
        for (const text of split(value))
          pieces.push({ text, part: p.id, ordinal: ordinal++, locator: p.filename + ' · ' + b.locator })
        if (!model.local) break
      }
    }
  }
  return pieces.map((p) => {
    const text = model.local
      ? p.text
      : p.text.replace(/[\w.+-]+@[\w.-]+\.[a-z]+|\b1[3-9]\d{9}\b/gi, '⟦隐去⟧')
    const payload: Prepared = {
      model,
      priority: 3,
      stamp: auth.stamp,
      input: {
        task: 'vector',
        structured: false,
        maxOutput: 0,
        blocks: [{ blockId: 'b1', text, ...(p.part !== 'body' ? { form: 'fragment' } : {}) }]
      }
    }
    const job: Job = {
      accountId: a,
      task: 'vector',
      model: id,
      mode: 'automatic',
      sources: [{ id: ref.id, revision: ref.revision }]
    }
    return {
      ...p,
      text,
      hash: hash([a, space(id), text]),
      tokens: Buffer.byteLength(text),
      payload,
      job
    }
  })
}
export const fingerprint = (pieces: ReturnType<typeof material>) =>
  hash(pieces.map((p) => [p.part, p.ordinal, p.hash, p.locator]))
export async function plan(
  core: DB,
  vault: Vault,
  opt: Range,
  exists: (key: string) => boolean,
  damaged = false
): Promise<Plan> {
  const auth = policy(core, opt.accountId)
  requireAllowed(auth.active)
  const off = opt.mode === 'off'
  const model = off ? profiles.find((p) => p.id === opt.model)! : permission(auth, opt.model)
  if (
    !off &&
    ((opt.mode === 'custom' && !opt.folderId && opt.after === undefined && opt.before === undefined) ||
      (opt.parts === 'selected' && !opt.selected?.length) ||
      (opt.before ?? Infinity) <= (opt.after ?? -Infinity))
  )
    throw Error('INPUT')
  const refs: Ref[] = []
  const seen = new Set<string>()
  let blocks = 0,
    tokens = 0,
    micro = 0,
    remaining = 0,
    skipped = 0,
    last = 0
  const { caps, reviewAt } = config(core),
    used = totals(core)
  const budget =
    reviewAt === null
      ? Math.max(0, Math.min(caps.day - used.day, caps.month - used.month) - caps.manualReserve)
      : 0
  const read = core.prepare(
    `SELECT m.rowid,m.id,m.revision FROM messages m WHERE m.account_id=? AND m.rowid>? AND m.received_at>=? AND m.received_at<? AND (? IS NULL OR EXISTS(SELECT 1 FROM message_locations l WHERE l.account_id=m.account_id AND l.message_id=m.id AND l.active=1 AND l.folder_id=?)) ORDER BY m.rowid LIMIT 100`
  )
  while (!off) {
    const batch = read.all(
      opt.accountId,
      last,
      opt.after ?? -8640000000000000,
      opt.before ?? 8640000000000000,
      opt.folderId ?? null,
      opt.folderId ?? null
    ) as { rowid: number; id: string; revision: number }[]
    if (!batch.length) break
    for (const r of batch) {
      last = r.rowid
      let pieces
      try {
        pieces = material(core, opt, auth, r)
      } catch (e) {
        if (e instanceof Error && e.message === 'POLICY') {
          skipped++
          continue
        }
        throw e
      }
      if (!pieces.length) {
        skipped++
        continue
      }
      refs.push({ id: r.id, revision: r.revision, fingerprint: fingerprint(pieces) })
      for (const p of pieces) {
        blocks++
        if (seen.has(p.hash)) continue
        seen.add(p.hash)
        if (exists(p.hash)) continue
        remaining++
        tokens += p.tokens
        micro += estimate(p.payload)
      }
    }
    await setImmediate()
    requireAllowed(hash(policy(core, opt.accountId).stamp) === hash(auth.stamp))
  }
  const disk = statfsSync(vault.dir)
  const dim = dimensions[opt.model]
  const quote = {
    estimateId: randomUUID(),
    blocks,
    messages: refs.length,
    unique: seen.size,
    remaining,
    skipped,
    space: space(opt.model),
    dimensions: dim,
    bytes: seen.size * dim * 4,
    overhead: Math.ceil(seen.size / 1024) * 1024 * dim * 4 - seen.size * dim * 4 + blocks * 512 + 262144,
    free: disk.bavail * disk.bsize,
    tokens,
    price: model.price!.input,
    micro,
    budget,
    damaged
  }
  return { refs, options: opt, stamp: hash(auth.stamp), until: Date.now() + 600000, quote }
}
