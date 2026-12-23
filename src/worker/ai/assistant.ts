import { protect } from './terms.ts'
import { compare, fixed } from '../../shared/proof.ts'
import type { Options, Write, Proposal } from '../../shared/language.ts'
import type { Version } from '../../shared/writing.ts'
import { loadDraft, head } from '../writing/drafts.ts'
import { gateway, hash, type Job, type DB, type Invoke } from './gateway.ts'
import { policy, setPolicy, requireAllowed, source } from './access.ts'
import { prepare } from './policy.ts'
import { locateRuns } from './anchors.ts'

export function preferences(db: DB, a: string, update?: Options & { revision: number }) {
  if (update) {
    const { revision, ...opts } = update
    if (revision !== policy(db, a).revision) throw Error('CONFLICT')
    setPolicy(
      db,
      a,
      {
        ...opts,
        automatic: opts.enabled,
        ...(!opts.enabled ? { vector: false, searchRun: undefined, searchSpace: undefined } : {}),
        preset: 'local',
        providers: opts.enabled ? ['device', 'device-b'] : []
      },
      false
    )
  }
  const { config: c, revision } = policy(db, a)
  const { enabled, model, native, target, translation, writing, autoTranslate, analysis, strict } = c
  return {
    revision,
    enabled,
    model,
    native,
    target,
    translation,
    writing,
    autoTranslate,
    analysis,
    strict
  }
}
function build(db: DB, j: Job) {
  const r = j.draft!
  const { accountId } = r.draft,
    c = policy(db, accountId).config
  const old = loadDraft(db, r.draft),
    d = loadDraft(db, { accountId, id: r.draft.id })
  requireAllowed(d && old && accountId === j.accountId)
  if (d.source) {
    const v = Number(
      db
        .prepare('SELECT revision FROM messages WHERE account_id=? AND id=?')
        .pluck()
        .get(accountId, d.source.id)
    )
    source(db, accountId, d.source.id, v, policy(db, accountId), true)
  }
  const reverse = r.task === 'reverse'
  const translate = ['translate', 'reverse', 'revise'].includes(r.task)
  requireAllowed(translate ? c.translation : c.writing)
  const spans = locateRuns(old, d, r)
  const p = prepare(db, j)
  requireAllowed(p.model.local)
  const context = p.input.blocks.map((b) => b.text)
  p.input.blocks = spans.map(({ blockId, original }) => ({ blockId, text: original }))
  if (reverse) protect(db, p, accountId, { noRead: true })
  else {
    p.input.operation = r.task
    if (context.length) p.input.context = context
    const flags = d.source
      ? db
          .prepare('SELECT policy_json FROM messages WHERE account_id=? AND id=?')
          .pluck()
          .get(accountId, d.source.id)
      : undefined
    protect(db, p, accountId, {
      choices: r.choices,
      noRead: r.noRead,
      contact: d.envelope.to[0]?.address,
      project: flags ? JSON.parse(String(flags)).project : undefined
    })
  }
  p.stamp = [p.stamp, hash([d.envelope, d.source, old.revision, r.task, 'draft/1'])]
  return { p, spans }
}
function draftJob(db: DB, r: Write): Job {
  const { accountId } = r.draft
  if (head(db, r.draft) !== r.draft.revision) throw Error('STALE')
  const d = loadDraft(db, r.draft)
  requireAllowed(d)
  const reverse = r.task === 'reverse'
  const context = ['reply', 'pointReply'].includes(r.task)
  if (context) requireAllowed(d.source)
  const sources: Job['sources'] = []
  if (d.source) {
    const revision = Number(
      db
        .prepare('SELECT revision FROM messages WHERE account_id=? AND id=?')
        .pluck()
        .get(accountId, d.source.id)
    )
    requireAllowed(revision > 0)
    if (context || r.task === 'proofread') sources.push({ id: d.source.id, revision })
  }
  const { jobId, ...stable } = r
  return {
    accountId,
    mode: 'manual',
    draft: { ...stable, jobId: '' },
    model: r.modelRef,
    sources,
    task: reverse
      ? 'backtranslation'
      : r.task === 'translate'
        ? 'translation'
        : r.task === 'proofread'
          ? 'review'
          : 'writing',
    target: r.target,
    ...(reverse
      ? {}
      : { instruction: r.instruction, tone: r.task === 'translate' ? 'faithful' : r.tone }),
    noRead: reverse || r.noRead,
    noWrite: r.noWrite,
    temporary: r.temporary
  }
}
const active = new WeakMap<DB, Map<string, string>>()
const key = ({ accountId, id }: Version) => accountId + '/' + id
export const hasProposal = (db: DB, d: Version) => !!active.get(db)?.has(key(d))
export function assistant(db: DB, invoke: Invoke) {
  const locks = active.get(db) ?? new Map<string, string>()
  active.set(db, locks)
  const engine = gateway(db, (j) => build(db, j).p, invoke)
  type Pending = { r: Write; job: Job; stamp: string; cancel: () => void; value?: Proposal }
  const jobs = new Map<string, Pending>()
  function release({ draft, jobId }: Pick<Write, 'draft' | 'jobId'>) {
    const item = jobs.get(jobId)
    if (!item || locks.get(key(draft)) !== jobId || key(item.r.draft) !== key(draft)) return false
    item.cancel()
    jobs.delete(jobId)
    locks.delete(key(draft))
    return true
  }
  function locate({
    draft,
    jobId,
    edits
  }: Pick<Write, 'draft' | 'jobId'> & { edits?: string[] }): Proposal {
    const item = jobs.get(jobId)
    requireAllowed(item?.value && locks.get(key(draft)) === jobId)
    if (head(db, draft) !== draft.revision) throw Error('STALE')
    const { p, spans } = build(db, item.job)
    if (hash([p.stamp, p.input]) !== item.stamp) throw Error('STALE')
    if (edits && edits.length !== spans.length) throw Error('INPUT')
    const changes = spans.map((s, i) => ({
      ...s,
      replacement: edits?.[i] ?? item.value!.changes[i]!.replacement
    }))
    for (const c of changes)
      if (
        hash(fixed(c.original)) !== hash(fixed(c.replacement)) ||
        /[⟦⟧]|<\/?[a-z][^>]*>/i.test(c.replacement)
      )
        throw Error('OUTPUT')
    const differences = new Set(item.value.differences)
    if (item.r.task !== 'reverse') {
      const d = loadDraft(db, draft)!
      for (const [index, c] of changes.entries()) {
        const base = c.original || item.r.instruction
        if (base)
          for (const issue of compare(base, c.replacement))
            differences.add('第 ' + (index + 1) + ' 段 · ' + issue)
        if (
          /附上|附件|attached|attachment|ci-joint/i.test(c.replacement) &&
          !d.parts.some((f) => !f.inline)
        )
          differences.add('第 ' + (index + 1) + ' 段提到附件，未添加普通附件')
      }
      if (item.r.task === 'proofread' && typeof d.privateState.proofSource === 'string')
        for (const issue of compare(d.privateState.proofSource, changes.map((c) => c.original).join('')))
          differences.add(issue)
    }
    return { ...item.value, changes, differences: [...differences] }
  }
  async function suggest(r: Write): Promise<Proposal> {
    const job = draftJob(db, r)
    const { p, spans } = build(db, job)
    const prior = locks.get(key(r.draft))
    if (prior) release({ draft: r.draft, jobId: prior })
    if (jobs.has(r.jobId) || jobs.size >= 32) throw Error('CONFLICT')
    const work = engine.run(job)
    const item: Pending = { r, job, cancel: work.cancel, stamp: hash([p.stamp, p.input]) }
    jobs.set(r.jobId, item)
    locks.set(key(r.draft), r.jobId)
    try {
      const out = await work.result
      if (jobs.get(r.jobId) !== item || !(out.kind === 'writing' || out.kind === 'translation'))
        throw Error('STALE')
      const changes = spans.map((s) => ({
        ...s,
        replacement:
          out.kind === 'writing'
            ? out.changes.find((x) => x.blockId === s.blockId)!.text
            : out.pairs.find((x) => x.blockId === s.blockId)!.translated
      }))
      item.value = {
        changes,
        jobId: r.jobId,
        model: r.modelRef,
        memory: p.input.memory?.map((m) => m.text) ?? [],
        missing: out.kind === 'writing' ? out.missing : [],
        differences: out.kind === 'writing' ? out.differences : []
      }
      return locate({ draft: { ...r.draft, revision: head(db, r.draft) }, jobId: r.jobId })
    } catch (e) {
      if (jobs.get(r.jobId) === item) release(r)
      throw e
    }
  }
  return { suggest, locate, release }
}
