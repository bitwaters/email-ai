import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase, type Vault } from '../storage/database.ts'
import type { Operation } from '../../shared/accounts.ts'
import type { Range, Status } from '../../shared/search.ts'
import { hash, type DB } from '../ai/gateway.ts'
import { policy, setPolicy, requireAllowed, sensitive } from '../ai/access.ts'
import { begin, reserve, settle } from '../ai/budget.ts'
import { simulate, type Encoder } from './embedding.ts'
import { dimensions, space, plan, permission, material, fingerprint, type Plan } from './scope.ts'

type Model = Range['model']
type Run = { plan: Plan; status: Status; db: DB; stamp: string }
type Control = Extract<Operation, { kind: 'search:manage' }>['input']
export type Candidate = {
  account_id: string
  message_id: string
  text: string
  locator: string
  part: string
  score: number
}
export function vectors(core: DB, vault: Vault, load: (db: DB) => void, encoder: Encoder = simulate) {
  const plans = new Map<string, Plan>()
  const runs = new Map<string, Run>()
  const handles = new Map<string, DB>()
  const base = (a: string) => join(vault.dir, 'semantic-' + hash(a))
  const path = (a: string, id: Model) => join(base(a), hash(space(id)))
  function open(a: string, id: Model, create = false) {
    const dir = path(a, id)
    const existing = handles.get(dir)
    if (existing?.open) return existing
    const fresh = !existsSync(join(dir, 'vector.db'))
    if (fresh && !create) return
    if (fresh) mkdirSync(dir, { recursive: true, mode: 0o700 })
    const db = openDatabase(
      { ...vault, dir, fresh },
      'vector',
      `
 CREATE TABLE info(space TEXT NOT NULL,options TEXT);
 CREATE TABLE content(rowid INTEGER PRIMARY KEY,digest TEXT UNIQUE NOT NULL);
 CREATE VIRTUAL TABLE vectors USING vec0(embedding float[${dimensions[id]}]);
 CREATE TABLE links(run TEXT NOT NULL,id TEXT NOT NULL,rev INTEGER NOT NULL,part TEXT NOT NULL,ordinal INTEGER NOT NULL,content INTEGER REFERENCES content,PRIMARY KEY(run,id,part,ordinal));
 CREATE INDEX lookup_link ON links(content,run);
 CREATE TRIGGER remove_embedding AFTER DELETE ON content BEGIN DELETE FROM vectors WHERE rowid=OLD.rowid; END;
 `,
      load
    )
    try {
      if (fresh) db.prepare('INSERT INTO info(space) VALUES(?)').run(space(id))
      if (db.prepare('SELECT space FROM info').pluck().get() !== space(id)) throw Error('STORAGE')
      handles.set(dir, db)
      return db
    } catch (e) {
      db.close()
      throw e
    }
  }
  function stop(a: string) {
    const active = runs.get(a)
    if (active) active.status.phase = 'cancelled'
    runs.delete(a)
    plans.delete(a)
  }
  function clear(a: string, id: Model) {
    const dir = path(a, id)
    handles.get(dir)?.close()
    handles.delete(dir)
    rmSync(dir, { force: true, recursive: true })
  }
  function purge(a: string) {
    stop(a)
    for (const id of Object.keys(dimensions) as Model[]) clear(a, id)
    rmSync(base(a), { force: true, recursive: true })
  }
  async function estimate(opt: Range) {
    const a = opt.accountId
    if (runs.get(a)?.status.phase === 'running') throw Error('UNAVAILABLE')
    let has: ReturnType<DB['prepare']> | undefined,
      damaged = false
    try {
      has = open(a, opt.model)?.prepare('SELECT 1 FROM content WHERE digest=?')
    } catch {
      damaged = true
    }
    const p = await plan(core, vault, opt, (k) => !!has?.get(k), damaged)
    plans.set(a, p)
    return p.quote
  }
  function encode(id: Model, text: string) {
    const value = encoder(id, text)
    if (
      value.length !== dimensions[id] ||
      !value.every(Number.isFinite) ||
      Math.abs(Math.hypot(...value) - 1) > 0.001
    )
      throw Error('UNAVAILABLE')
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  }
  function advance(a: string, run: Run) {
    const { status: s, db, plan: p } = run
    if (s.phase !== 'running' || runs.get(a) !== run) return
    try {
      const opt = p.options,
        auth = policy(core, a)
      requireAllowed(
        hash(auth.stamp) === run.stamp &&
          auth.config.vector &&
          auth.config.searchRun === p.quote.estimateId
      )
      for (let i = 0; i < 5 && s.done < s.total; i++) {
        const r = p.refs[s.done]!
        const pieces = material(core, opt, auth, r)
        requireAllowed(fingerprint(pieces) === r.fingerprint)
        for (const b of pieces) {
          let row = db.prepare('SELECT rowid FROM content WHERE digest=?').pluck().get(b.hash) as
            number | undefined
          if (!row) {
            const charge = reserve(core, p.quote.estimateId, b.job, b.payload)
            begin(core, charge)
            let vector
            try {
              vector = encode(opt.model, b.text)
            } catch (e) {
              settle(core, charge, 'unknown')
              throw e
            }
            settle(core, charge, 'used', { input: b.tokens, output: 0 })
            s.micro += b.tokens * p.quote.price
            row = db.transaction(() => {
              const key = db.prepare('INSERT INTO content(digest) VALUES(?)').run(b.hash).lastInsertRowid
              db.prepare('INSERT INTO vectors(rowid,embedding) VALUES(?,?)').run(BigInt(key), vector)
              return Number(key)
            })()
          }
          db.prepare('INSERT OR REPLACE INTO links VALUES(?,?,?,?,?,?)').run(
            p.quote.estimateId,
            r.id,
            r.revision,
            b.part,
            b.ordinal,
            row
          )
        }
        s.done++
      }
      if (s.done === s.total) {
        db.transaction(() => {
          db.prepare('DELETE FROM links WHERE run<>?').run(p.quote.estimateId)
          db.exec(
            'DELETE FROM content WHERE NOT EXISTS (SELECT 1 FROM links l WHERE l.content=content.rowid)'
          )
        })()
        s.phase = 'complete'
        p.refs = []
      } else setImmediate(() => advance(a, run))
    } catch (e) {
      s.phase = 'error'
      s.reason =
        e instanceof Error && e.message === 'BUDGET'
          ? '预算不足或待核'
          : '权限、原件或索引已变化，请重新估算'
    }
  }
  const empty = (phase: Status['phase'], label = ''): Status => ({
    phase,
    done: 0,
    total: 0,
    micro: 0,
    space: label
  })
  function manage(input: Control, approved: boolean): Status {
    const a = input.accountId,
      auth = policy(core, a),
      current = runs.get(a),
      c = auth.config
    requireAllowed(auth.active)
    const active = c.enabled && c.vector && c.searchSpace && c.searchRun
    switch (input.action) {
      case 'status':
        return !active ? empty('off') : (current?.status ?? empty('ready', space(c.searchSpace!)))
      case 'pause':
      case 'resume':
      case 'cancel': {
        if (!current || !active) throw Error('INPUT')
        const s = current.status
        if (input.action === 'cancel') {
          if (s.phase === 'running' || s.phase === 'paused') {
            s.phase = 'cancelled'
            current.plan.refs = []
          }
        } else if (input.action === 'pause' && s.phase === 'running') s.phase = 'paused'
        else if (input.action === 'resume' && s.phase === 'paused') {
          s.phase = 'running'
          setImmediate(() => advance(a, current))
        }
        return { ...s }
      }
      case 'clear': {
        requireAllowed(approved && input.model)
        stop(a)
        if (input.model === c.searchSpace)
          setPolicy(core, a, { vector: false, searchRun: undefined, searchSpace: undefined })
        clear(a, input.model)
        return empty('off')
      }
      case 'start': {
        const p = plans.get(a)
        requireAllowed(
          approved &&
            p &&
            p.quote.estimateId === input.estimateId &&
            p.until > Date.now() &&
            p.stamp === hash(auth.stamp)
        )
        const opt = p.options,
          id = opt.model
        if (opt.mode === 'off') {
          stop(a)
          setPolicy(core, a, { vector: false, searchRun: undefined, searchSpace: undefined })
          return empty('off')
        }
        permission(auth, id)
        if (p.quote.micro > p.quote.budget) throw Error('BUDGET')
        if (p.quote.bytes + p.quote.overhead > p.quote.free || p.quote.damaged) throw Error('STORAGE')
        const db = open(a, id, true)!
        stop(a)
        setPolicy(core, a, {
          vector: true,
          searchSpace: id,
          searchRun: p.quote.estimateId,
          ...(id === 'embed' ? {} : { vectorModel: id })
        })
        const run = {
          plan: p,
          status: { ...empty('running', p.quote.space), total: p.refs.length },
          db,
          stamp: hash(policy(core, a).stamp)
        }
        db.prepare('UPDATE info SET options=?').run(JSON.stringify(opt))
        runs.set(a, run)
        setImmediate(() => advance(a, run))
        return { ...run.status }
      }
    }
  }
  function nearest(a: string, text: string, local: boolean) {
    const auth = policy(core, a),
      c = auth.config,
      id = c.searchSpace
    if (
      !id ||
      !c.searchRun ||
      !c.vector ||
      !c.enabled ||
      !auth.active ||
      (id === 'embed' && (local || sensitive.test(text)))
    )
      return []
    if (id !== 'embed' && c.vectorModel !== id) return []
    const model = permission(auth, id)
    const db = open(a, id)
    if (!db || !db.prepare('SELECT 1 FROM links WHERE run=? LIMIT 1').get(c.searchRun)) return []
    const scope = db.prepare('SELECT options FROM info').pluck().get() as string
    if (!scope) return []
    const opt: Range = JSON.parse(scope)
    requireAllowed(opt.accountId === a && opt.model === id)
    const safeText = model.local
      ? text
      : text.replace(/[\w.+-]+@[\w.-]+\.[a-z]+|\b1[3-9]\d{9}\b/gi, '⟦隐去⟧')
    const input = {
      task: 'vector' as const,
      structured: false,
      maxOutput: 0,
      blocks: [{ blockId: 'b1', text: safeText }]
    }
    const charge = reserve(
      core,
      crypto.randomUUID(),
      { accountId: a, mode: 'manual', task: 'vector', sources: [] },
      { model, input, priority: 0, stamp: auth.stamp }
    )
    begin(core, charge)
    let vector
    try {
      vector = encode(id, safeText)
    } catch (e) {
      settle(core, charge, 'unknown')
      throw e
    }
    settle(core, charge, 'used', { input: Buffer.byteLength(safeText), output: 0 })
    const rows = db
      .prepare(
        `WITH nearest AS MATERIALIZED (SELECT rowid,distance FROM vectors WHERE embedding MATCH ? AND k=160)
 SELECT l.id,l.rev,l.part,l.ordinal,c.digest,v.distance FROM nearest v CROSS JOIN content c ON c.rowid=v.rowid CROSS JOIN links l ON l.content=c.rowid WHERE l.run=? ORDER BY v.distance LIMIT 300`
      )
      .all(vector, c.searchRun) as {
      id: string
      rev: number
      part: string
      ordinal: number
      digest: string
      distance: number
    }[]
    const hits: Candidate[] = []
    for (const r of rows) {
      const score = 1 - (r.distance * r.distance) / 2
      if (score < 0.35 || hits.some((h) => h.message_id === r.id)) continue
      try {
        if (
          opt.folderId &&
          !core
            .prepare(
              'SELECT 1 FROM message_locations WHERE account_id=? AND message_id=? AND active=1 AND folder_id=?'
            )
            .get(a, r.id, opt.folderId)
        )
          continue
        const p = material(core, opt, auth, { id: r.id, revision: r.rev }).find(
          (b) => b.hash === r.digest && b.part === r.part && b.ordinal === r.ordinal
        )
        if (p)
          hits.push({
            account_id: a,
            message_id: r.id,
            text: p.text,
            locator: p.locator,
            part: r.part,
            score
          })
      } catch {
        /* Disposed or revoked source. */
      }
    }
    return hits
  }
  return {
    estimate,
    manage,
    nearest,
    purge,
    path,
    close() {
      for (const a of runs.keys()) stop(a)
      for (const db of handles.values()) db.close()
      handles.clear()
    }
  }
}
