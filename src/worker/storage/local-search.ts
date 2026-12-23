import type Database from 'better-sqlite3'
import type { Candidate } from '../search/vectors.ts'
import { presentText, personal } from '../tasks/candidates.ts'
import { attachments } from './attachment-text.ts'
import { existsSync, mkdtempSync, renameSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { openDatabase, type Vault } from './database.ts'
import { messageProjection, summary, type Summary } from '../mail/inbox.ts'
import { fail, type Operation, type Response } from '../../shared/accounts.ts'
import type { z } from 'zod'
import { policy, source as evidence } from '../ai/access.ts'
import { savedQuery, type searchInput, type searchOutput } from '../../shared/search.ts'

type Query = z.infer<typeof searchInput>
type Hit = z.infer<typeof searchOutput>['items'][number]
type Search = Extract<Operation, { kind: 'search:query' | 'search:index' }>
type Change = { seq: number; account_id: string; object_key: string; op: string }
type Field = 'sender' | 'subject' | 'body' | 'filenames' | 'translation' | 'extracted'
const segment = new Intl.Segmenter('zh-CN', { granularity: 'word' })
export function terms(raw: string) {
  return Array.from(segment.segment(raw.normalize('NFC')))
    .filter((w) => w.isWordLike)
    .map((w) => w.segment)
}
const norm = (t: string) => t.normalize('NFC').toLocaleLowerCase('zh-CN')
const quantity =
  /(?<![\w.+-])[+-]?\d+(?:\.\d+)?[ \t]*(?:kW|MW|W|kV|V|kWh|mm|cm|km|m²|m³|m|kg|MPa|Pa|Hz)(?!\w)/g
const codes = /(?<![\w-])(?=[\w-]*\d)(?:[A-Za-z\d]+(?:-[A-Za-z\d]+)+|[A-Za-z]+\d+[A-Za-z\d]*)(?![\w-])/g
export function exactKeys(text: string) {
  const keys = new Map<string, string>()
  const rest = text.normalize('NFC').replace(quantity, (q) => {
    keys.set(q.replace(/[ \t]/g, ''), 'quantity')
    return ' '
  })
  for (const key of rest.match(codes) ?? []) {
    keys.set(key, 'code')
    const number = key.match(/-(\d{4}-\d{4})$/)?.[1]
    if (number) keys.set(number, 'code')
  }
  return keys
}
const fieldNames: Record<Field, string> = {
  sender: '联系人',
  subject: '主题',
  body: '正文',
  filenames: '附件名',
  translation: '缓存译文',
  extracted: '附件内容'
}
export function parse(input: Query) {
  const filters: Record<string, string> = {}
  const commitment = /^我(什么时候|何时)承诺(提交|反馈)?复核意见[？?]?$/.test(input.text)
  const request = commitment
    ? '复核意见'
    : input.text.replace(/^([A-Za-z]+\d+)\s*最新收到哪版[，, ]+哪版可施工[?？]?$/, '$1')
  const rest = request
    .replace(
      /(?:^|\s)(from|to|account|after|before|filetype|has|is|subject|body|filename):("[^"]+"|\S+)/gi,
      (_, k: string, v: string) => {
        const name = k.toLowerCase()
        if (Object.hasOwn(filters, name)) throw Error('INPUT')
        filters[name] = v.replace(/^"|"$/g, '')
        return ' '
      }
    )
    .trim()
  if ((filters.is && filters.is !== 'unread') || (filters.has && filters.has !== 'attachment'))
    throw Error('INPUT')
  for (const t of [filters.after, filters.before])
    if (
      t &&
      (!/^\d{4}-\d\d-\d\d$/.test(t) ||
        !Number.isFinite(Date.parse(t)) ||
        new Date(t).toISOString().slice(0, 10) !== t)
    )
      throw Error('INPUT')
  if (filters.before && filters.after && filters.before <= filters.after) throw Error('INPUT')
  const keys = exactKeys(rest)
  const text = rest.replace(quantity, ' ').replace(codes, ' ')
  const words = [...new Set(terms(text))]
  const phrases = Array.from(rest.matchAll(/"([^"]+)"/g), (m) => norm(m[1]!))
  if (
    words.length > 64 ||
    keys.size > 20 ||
    (!words.length && !keys.size && !Object.keys(filters).length)
  )
    throw Error('INPUT')
  const match = words.map((word) => '"' + word.replaceAll('"', '""') + '"').join(' AND ')
  return { filters, words, phrases, keys, match, rest, commitment }
}

export function localSearch(
  core: Database.Database,
  vault: Vault,
  schema: string,
  incomplete: (id: string) => boolean
) {
  let index: Database.Database | undefined
  let busy = false
  let damaged = false
  const upgrading = !core.prepare("SELECT 1 FROM sqlite_schema WHERE name='translated_source'").get()
  core.exec(`CREATE INDEX IF NOT EXISTS pending_text ON index_changes(seq) WHERE text_done=0;
 CREATE INDEX IF NOT EXISTS pending_headers ON messages(account_id) WHERE content_state='headers';
 CREATE INDEX IF NOT EXISTS translated_source ON ai_results(account_id,json_extract(source_json,'$[0].id'),created_at DESC) WHERE kind='translation';`)
  if (upgrading && existsSync(join(vault.dir, 'search.db')))
    core.exec(`INSERT INTO index_changes(account_id,object_key,revision,op)
 SELECT DISTINCT m.account_id,m.id,m.revision,'upsert' FROM ai_results a JOIN messages m ON m.account_id=a.account_id AND m.id=json_extract(a.source_json,'$[0].id') WHERE a.kind='translation'`)
  const translations = core.prepare(
    `SELECT result_json FROM ai_results WHERE kind='translation' AND account_id=? AND json_extract(source_json,'$[0].id')=? AND json_extract(source_json,'$[0].revision')=? AND json_array_length(source_json)=1 AND json_extract(source_json,'$[0].part') IS NULL ORDER BY created_at DESC LIMIT 4`
  )
  function cached(id: string, key: string, revision: number) {
    const rows = translations.pluck().all(id, key, revision) as string[]
    if (!rows.length) return ''
    try {
      const auth = policy(core, id)
      if (!auth.active || !auth.config.enabled || !auth.config.translation) return ''
      evidence(core, id, key, revision, auth, true)
      return rows
        .flatMap((r) => JSON.parse(r).pairs.map((p: { translated: string }) => p.translated))
        .join('\n')
    } catch {
      return ''
    }
  }
  const current = core.prepare(
    messageProjection.replace(
      ' FROM messages m WHERE ',
      ',m.plain,m.recipients_json,m.content_state FROM messages m WHERE '
    ) +
      `m.account_id=? AND m.id=? AND m.content_state<>'removed' AND COALESCE(json_extract(m.policy_json,'$.review'),'')<>'quarantine' AND NOT coalesce(json_extract(m.policy_json,'$.remoteGone'),0)`
  )
  const files = attachments(core, vault)
  const data = (accountId: string, id: string) => {
    const row = current.get(accountId, id) as
      (Summary & { plain: string; recipients_json: string; content_state: string }) | undefined
    if (!row) return
    const source = summary(row)
    const parts = source.attachmentCount ? files.parts(accountId, id) : []
    const { to, cc } = JSON.parse(row.recipients_json)
    const recipients = [...to, ...cc].join(' ')
    const from = (source.from.label ?? '') + ' ' + source.from.address
    const fields = {
      sender: from + ' ' + recipients,
      subject: row.subject,
      body: row.plain ?? '',
      translation: cached(accountId, id, row.revision),
      filenames: parts.map((p) => p.filename).join(' '),
      extracted: parts.flatMap((p) => p.blocks.map((b) => b.text)).join('\n')
    }
    return { parts, source, fields, from, recipients }
  }
  // Bind each prepared statement to its own encrypted index. A rebuilt
  // connection never inherits a statement from the previous generation.
  function writer(db: Database.Database) {
    return {
      remove: db.prepare('DELETE FROM documents WHERE account_id=? AND message_id=?'),
      document: db.prepare(
        `INSERT INTO documents(account_id,message_id,source_kind,part_key,revision,locator_json) VALUES(?,?,'message','body',?,'{}')`
      ),
      text: db.prepare(
        'INSERT INTO terms(rowid,sender,subject,body,translation,filenames,extracted) VALUES(?,?,?,?,?,?,?)'
      ),
      exact: db.prepare('INSERT INTO exact_terms VALUES(?,?,?)')
    }
  }
  const writers = new WeakMap<Database.Database, ReturnType<typeof writer>>()
  function write(db: Database.Database, id: string, key: string) {
    let w = writers.get(db)
    if (!w) {
      w = writer(db)
      writers.set(db, w)
    }
    w.remove.run(id, key)
    const row = data(id, key)
    if (!row) return
    const rowid = w.document.run(id, key, row.source.revision).lastInsertRowid
    const raw = Object.values(row.fields)
    w.text.run(rowid, ...raw.map((t) => terms(t).join(' ')))
    for (const [term, kind] of exactKeys(raw.join('\n'))) w.exact.run(rowid, kind, term)
  }
  const changes = core.prepare(
    'SELECT seq,account_id,object_key,op FROM index_changes WHERE text_done=0 ORDER BY seq LIMIT 100'
  )
  const ack = core.prepare('UPDATE index_changes SET text_done=1 WHERE seq=?')
  function pump(db: Database.Database) {
    const rows = changes.all() as Change[]
    if (!rows.length) return false
    core.transaction(
      db.transaction(() => {
        for (const r of rows) {
          if (r.op === 'purge_account')
            db.prepare('DELETE FROM documents WHERE account_id=?').run(r.account_id)
          else write(db, r.account_id, r.object_key)
        }
      })
    )()
    core.transaction(() => {
      for (const r of rows) ack.run(r.seq)
    })()
    return rows.length === 100
  }
  const ids = () => core.prepare('SELECT id FROM accounts').pluck().all() as string[]
  async function rebuild() {
    const dir = mkdtempSync(join(vault.dir, 'rebuild-'))
    const fresh = openDatabase({ ...vault, dir, fresh: true }, 'search', schema)
    const through = core.prepare('SELECT coalesce(max(seq),0) FROM index_changes').pluck().get()
    try {
      let last = 0
      const select = core.prepare(
        "SELECT rowid,account_id,id FROM messages WHERE rowid>? AND content_state<>'removed' ORDER BY rowid LIMIT 100"
      )
      for (;;) {
        const rows = select.all(last) as { rowid: number; account_id: string; id: string }[]
        if (!rows.length) break
        core.transaction(
          fresh.transaction(() => {
            for (const r of rows) write(fresh, r.account_id, r.id)
          })
        )()
        last = rows.at(-1)!.rowid
        await setImmediate()
      }
      fresh.exec("INSERT INTO terms(terms) VALUES('integrity-check')")
      if (fresh.pragma('integrity_check', { simple: true }) !== 'ok') throw Error('STORAGE')
      fresh.pragma('wal_checkpoint(TRUNCATE)')
    } finally {
      fresh.close()
    }
    index?.close()
    index = undefined
    // The old index is replaceable. Never move the core database or its WAL.
    const file = join(vault.dir, 'search.db')
    for (const suffix of ['-wal', '-shm'])
      if (existsSync(file + suffix)) renameSync(file + suffix, join(dir, 'previous' + suffix))
    renameSync(join(dir, 'search.db'), file)
    try {
      rmdirSync(dir)
    } catch {
      /* Stale encrypted sidecars are never opened with the replacement. */
    }
    index = openDatabase({ ...vault, fresh: false }, 'search', schema)
    core.prepare('UPDATE index_changes SET text_done=1 WHERE seq<=?').run(through)
    damaged = false
  }
  const inFolder = core.prepare(
    'SELECT 1 FROM message_locations WHERE account_id=? AND message_id=? AND folder_id=? AND active=1'
  )
  function query(db: Database.Database | undefined, q: Query, candidates?: Candidate[]): Response {
    const { filters: f, match, keys, words, phrases, rest, commitment } = parse(q)
    // One ACL check for this read snapshot. The composite FK removes orphaned sources.
    const availableAccounts = new Set(ids())
    if (q.accountIds.some((a) => !availableAccounts.has(a))) return fail('POLICY')
    const scope = q.accountIds.filter((id) => {
      if (!f.account) return true
      const a = core.prepare('SELECT address,provider FROM accounts WHERE id=?').get(id) as {
        address: string
        provider: string
      }
      return [a.address, a.provider, id].some((s) => norm(s) === norm(f.account!))
    })
    if (!scope.length) return fail('INPUT')
    const params: string[] = [...scope]
    let sql = 'SELECT d.account_id,d.message_id FROM documents d '
    if (match) sql += 'JOIN terms ON terms.rowid=d.rowid '
    else if (keys.size) sql += 'NOT INDEXED '
    sql += 'WHERE d.account_id IN (' + scope.map(() => '?').join(',') + ') '
    if (match) {
      sql += 'AND terms MATCH ? '
      params.push(
        (q.filters?.field ? q.filters.field + ' : (' : '') + match + (q.filters?.field ? ')' : '')
      )
    }
    for (const [term, kind] of keys) {
      sql += 'AND d.rowid IN (SELECT doc_rowid FROM exact_terms WHERE term=? AND kind=?) '
      params.push(term, kind)
    }
    sql += match ? 'ORDER BY terms.rowid DESC' : 'ORDER BY d.rowid DESC'
    const rows =
      candidates ??
      (db!.prepare(sql).iterate(...params) as IterableIterator<{
        account_id: string
        message_id: string
      }>)
    const items: Hit[] = []
    const limit = q.limit ?? 80
    let skip = Number(q.cursor ?? 0)
    let next: string | undefined
    for (const { account_id: id, message_id: key } of rows) {
      if (!scope.includes(id)) continue
      const row = data(id, key)
      if (!row) continue
      const { source, fields, from, recipients, parts } = row
      if (commitment) {
        const original = presentText(fields.body)
        if (
          !personal(core, id).own.has(source.from.address.toLowerCase()) ||
          !/(反馈|提交).{0,8}复核意见/.test(original) ||
          /自动回复|out of office|请你|无法|不能|不承诺/i.test(source.subject + ' ' + original) ||
          !core
            .prepare(
              `SELECT 1 FROM message_locations l JOIN folders f ON f.account_id=l.account_id AND f.id=l.folder_id WHERE l.account_id=? AND l.message_id=? AND l.active=1 AND f.purpose='sent'`
            )
            .get(id, key)
        )
          continue
      }
      if (q.folderIds && !q.folderIds.some((folder) => inFolder.get(id, key, folder))) continue
      if ((f.is || q.filters?.unread) && !source.unread) continue
      if (q.filters?.starred && !source.flagged) continue
      if ((f.has || q.filters?.hasAttachment) && !source.attachmentCount) continue
      if (
        (f.after && source.time < Date.parse(f.after + 'T00:00:00')) ||
        (f.before && source.time >= Date.parse(f.before + 'T00:00:00'))
      )
        continue
      if (
        (f.from && !norm(from).includes(norm(f.from))) ||
        (f.to && !norm(recipients).includes(norm(f.to)))
      )
        continue
      if (f.filetype && !parts.some((p) => norm(p.filename).endsWith('.' + norm(f.filetype!)))) continue
      if (
        (f.subject && !norm(fields.subject).includes(norm(f.subject))) ||
        (f.body && !norm(fields.body).includes(norm(f.body))) ||
        (f.filename && !norm(fields.filenames).includes(norm(f.filename)))
      )
        continue
      if (candidates) {
        const b = candidates.find((c) => c.account_id === id && c.message_id === key)!
        if (q.filters?.field && q.filters.field !== (b.part === 'body' ? 'body' : 'extracted')) continue
        if (phrases.some((p) => !norm(b.text).includes(p))) continue
        if (items.length === limit) break
        items.push({
          source,
          field: '语义 · ' + b.locator,
          snippet: b.text.slice(0, 160),
          locator: b.locator + ' · v' + source.revision,
          exact: false,
          ...(b.part === 'body' ? {} : { attachment: { accountId: id, id: b.part } })
        })
        continue
      }
      const entries = Object.entries(fields) as [Field, string][]
      const available = entries.filter(([field]) => !q.filters?.field || q.filters.field === field)
      const original = available.map(([, v]) => v).join('\n')
      const normalized = norm(original)
      if (
        phrases.some((p) => !normalized.includes(p)) ||
        words.some((w) => !normalized.includes(norm(w))) ||
        [...keys].some(([k]) => !exactKeys(original).has(k))
      )
        continue
      if (skip > 0) {
        skip--
        continue
      }
      if (items.length === limit) {
        next = String(Number(q.cursor ?? 0) + limit)
        break
      }
      const whole = rest && available.some(([, v]) => norm(v).includes(norm(rest))) ? rest : undefined
      const needle =
        whole ??
        [...keys.keys()][0] ??
        words[0] ??
        f.from ??
        f.to ??
        f.filename ??
        f.body ??
        f.subject ??
        f.filetype
      let [field, value] =
        available.find(([, v]) => keys.size && [...keys.keys()].every((k) => exactKeys(v).has(k))) ??
        available.find(
          ([key]) =>
            ((f.filename || f.filetype) && key === 'filenames') ||
            (f.body && key === 'body') ||
            (f.subject && key === 'subject')
        ) ??
        available.find(
          ([, v]) => needle && (norm(v).includes(norm(needle)) || exactKeys(v).has(needle))
        ) ??
        entries[1]!
      const matches = (t: string) =>
        !!needle && (norm(t).includes(norm(needle)) || exactKeys(t).has(needle))
      const part =
        field === 'extracted'
          ? parts.find((p) => p.blocks.some((b) => matches(b.text)))
          : field === 'filenames'
            ? parts.find((p) => matches(p.filename))
            : undefined
      const block = part?.blocks.find((b) => matches(b.text))
      if (block) value = block.text
      if (part && field === 'filenames') value = part.filename
      const highlight =
        needle &&
        (keys.get(needle) === 'quantity'
          ? value.match(quantity)?.find((v) => v.replace(/[ \t]/g, '') === needle)
          : needle)
      const at = highlight ? Math.max(0, norm(value).indexOf(norm(highlight)) - 24) : 0
      items.push({
        source,
        field: block ? part!.filename + ' · ' + block.locator : fieldNames[field],
        coverage: parts.map((p) => p.filename + ' · ' + p.status + (p.version ? ' · ' + p.version : '')),
        snippet: value.slice(at, at + 160),
        locator: [field, 'v' + source.revision, part?.version, block?.locator]
          .filter(Boolean)
          .join(' · '),
        highlight,
        exact: !!keys.size,
        ...(part ? { attachment: { accountId: id, id: part.id } } : {})
      })
    }
    const partial = scope.some(
      (id) =>
        incomplete(id) ||
        !!core
          .prepare("SELECT 1 FROM messages WHERE account_id=? AND content_state='headers' LIMIT 1")
          .get(id)
    )
    return { ok: true, value: { items, next, incomplete: partial, queryId: q.queryId } }
  }
  async function dispatch(op: Search): Promise<Response> {
    if (busy) {
      if (op.kind === 'search:index') return fail('UNAVAILABLE')
      while (busy) await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const allowed = ids()
    if (!op.input.accountIds.every((id) => allowed.includes(id))) return fail('POLICY')
    busy = true
    try {
      if (op.kind === 'search:index') {
        if (!allowed.every((id) => op.input.accountIds.includes(id))) return fail('POLICY')
        await rebuild()
        return { ok: true, value: { jobId: randomUUID() } }
      }
      if (damaged) return fail('STORAGE')
      if (!index) {
        if (!existsSync(join(vault.dir, 'search.db'))) await rebuild()
        else index = openDatabase({ ...vault, fresh: false }, 'search', schema)
      }
      while (pump(index!)) await setImmediate()
      return core.transaction(() => query(index!, op.input))()
    } catch (e) {
      if (e instanceof Error && e.message === 'INPUT') return fail('INPUT')
      damaged = true
      index?.close()
      index = undefined
      return fail('STORAGE')
    } finally {
      busy = false
    }
  }
  function purge(accountId: string) {
    if (busy) throw Error('BUSY')
    if (!index && existsSync(join(vault.dir, 'search.db')))
      index = openDatabase({ ...vault, fresh: false }, 'search', schema)
    index?.prepare('DELETE FROM documents WHERE account_id=?').run(accountId)
    if (index?.prepare('SELECT 1 FROM documents WHERE account_id=?').get(accountId))
      throw Error('STORAGE')
  }
  type SavedOp = Extract<Operation, { kind: 'search:save' | 'search:saved' | 'search:forget' }>
  function saved(op: SavedOp): Response {
    const allowed = core.prepare('SELECT id FROM accounts WHERE disconnected=0').pluck().all()
    if (op.kind === 'search:save') {
      const { query, name } = op.input
      if (!query.accountIds.every((a) => allowed.includes(a))) return fail('POLICY')
      try {
        parse({ ...query, queryId: randomUUID() })
      } catch {
        return fail('INPUT')
      }
      const id = randomUUID()
      core
        .prepare('INSERT INTO saved_searches VALUES(?,?,?,?)')
        .run(id, name, JSON.stringify(query), Date.now())
      return { ok: true, value: id }
    }
    const rows = core.prepare('SELECT * FROM saved_searches ORDER BY updated_at DESC').all() as {
      name: string
      id: string
      filter_json: string
    }[]
    const visible = rows.flatMap((r) => {
      const q = savedQuery.safeParse(JSON.parse(r.filter_json))
      return q.success && q.data.accountIds.every((a) => allowed.includes(a))
        ? [{ id: r.id, name: r.name, query: q.data }]
        : []
    })
    if (op.kind === 'search:saved') return { ok: true, value: visible }
    if (!visible.some((r) => r.id === op.input.id)) return fail('POLICY')
    core.prepare('DELETE FROM saved_searches WHERE id=?').run(op.input.id)
    return { ok: true, value: true }
  }
  return {
    saved,
    data,
    dispatch,
    filter: (q: Query, rows: Candidate[]) => query(undefined, q, rows),
    extractNext: files.processNext,
    purge,
    close() {
      index?.close()
      index = undefined
      vault.key.fill(0)
    }
  }
}
