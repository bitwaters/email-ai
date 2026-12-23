// Run after npm run build. Everything here is synthetic. No mail provider or remote AI.
import { chromium } from 'playwright-core'
import { suite, schema } from '../tests/search-store.mjs'
import { embedding } from '../tests/embedding-store.mjs'
import { fixtures, quality } from '../tests/search-quality.mjs'
import { openDatabase } from '../src/worker/storage/database.ts'
import { localSearch, terms, exactKeys } from '../src/worker/storage/local-search.ts'
import { searchInput, searchOutput } from '../src/shared/search.ts'
import { publish, digest } from '../src/worker/storage/objects.ts'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { cpus, release, totalmem, platform } from 'node:os'
import { statSync, statfsSync, writeFileSync } from 'node:fs'
const output = process.argv[2] ?? 'search-results.json'
const { classes, corpus } = fixtures()
const data = {
  platform: platform(),
  release: release(),
  cpu: cpus()[0].model,
  processors: cpus().length,
  memory: totalmem(),
  node: process.version,
  filesystem: statfsSync('.').type,
  method:
    'Production React workspace + Playwright bridge to SQLCipher localSearch. Isolated Chromium. Two animation frames after the matching result is committed. Cold reopens search.db, warm reuses it, backfill adds a pending batch of 32 per query. Core and OS cache stay live. Cloud wait and actual fees zero. Bulk repeated synthetic text, recent corpus vectors only.',
  tiers: []
}
const browser = await chromium.launch({
  executablePath: process.env.RELAY_CHROMIUM ?? '/usr/bin/chromium',
  chromiumSandbox: true,
  args: ['--disable-setuid-sandbox', '--disable-background-networking']
})
data.chromium = browser.version()
const fileSize = (file) =>
  ['', '-wal', '-shm'].reduce(
    (n, s) => n + (statSync(file + s, { throwIfNoEntry: false })?.size ?? 0),
    0
  )
const p95 = (arr) => arr.slice().sort((a, b) => a - b)[Math.ceil(arr.length * 0.95) - 1]
async function workspace(query) {
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  p.on('pageerror', (e) => console.log(e.message))
  await p.route('**/*', (r) => {
    const u = new URL(r.request().url())
    if (u.origin !== 'https://relay.invalid' || !/^\/(assets\/[\w.-]+|index.html)$/.test(u.pathname))
      return r.abort()
    return r.fulfill({ path: resolve('out/renderer' + u.pathname) })
  })
  await p.exposeFunction('lookup', query)
  await p.addInitScript(() => {
    localStorage.setItem('taskHome', 'mail')
    const result = (value) => async () => ({ ok: true, value })
    const skip = async () => ({ ok: false, error: { code: 'UNAVAILABLE', reason: 'offline' } })
    const list = result([])
    window.mailApi = {
      subscribe: () => () => {},
      storage: { lock: result({ mode: 'standard', locked: false }) },
      accounts: {
        list: result([
          {
            accountId: 'gmail',
            address: 'gmail@example.test',
            label: '模拟',
            capabilities: ['gmail'],
            revision: 1
          }
        ]),
        presets: result([{}]),
        folders: list
      },
      settings: { get: result({ revision: 0, data: { categories: [] } }) },
      sync: { status: list },
      ai: { options: skip },
      composer: { list: result({ items: [] }) },
      todos: { digest: skip },
      messages: { list: result({ items: [] }), detail: skip },
      search: {
        saved: list,
        more: skip,
        query: async (q) => {
          const v = await window.lookup(q)
          window.returned = { id: q.queryId, n: v.value.items.length }
          return v
        }
      }
    }
  })
  await p.goto('https://relay.invalid/index.html')
  await p.locator('.lookup input').waitFor({ timeout: 7500 })
  return p
}
async function screen(p, set) {
  return p.evaluate(async (set) => {
    const input = document.querySelector('.lookup input')
    const next = () => new Promise((r) => requestAnimationFrame(r))
    const samples = []
    for (const text of set) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      window.returned = null
      const start = performance.now()
      input.form.requestSubmit()
      while (
        !window.returned ||
        document.querySelector('.rows')?.dataset.queryId !== window.returned.id
      ) {
        if (performance.now() - start > 15000) throw Error('Timeout ' + text)
        await next()
      }
      await next()
      const ready = document.querySelector('.rows .letter:not(:disabled),.rows .empty')
      if (!ready || !ready.getBoundingClientRect().height) throw Error('Invisible result')
      samples.push({ text, ms: performance.now() - start, hits: window.returned.n })
    }
    return samples
  }, set)
}
async function tier(n) {
  const cleanup = []
  const t = { after: (f) => cleanup.unshift(f) }
  const c = suite(t)
  const { db, vault } = c
  const begin = performance.now()
  const { dir } = vault
  const ids = new Map(corpus.map((r) => [c.mail(r.text).id, r.id]))
  for (const txt of ['15kW', '-15 kW', '150 kW', '1.5 kW', 'R03', 'R3', 'MEP-B2-R04']) c.mail(txt)
  db.transaction(() => {
    for (let i = 0; i < 961; i++) c.mail('Internal correspondence archive reference ' + i)
  })()
  const payload = Buffer.from('工地记录 · 安全复核\n'.repeat(1024))
  const object = await publish(vault, 'gmail', payload)
  db.prepare("INSERT INTO blobs VALUES('gmail','part',?,?,?,'keep',0,NULL)").run(
    object,
    digest(payload),
    payload.length
  )
  db.prepare(
    "INSERT INTO attachments(account_id,id,message_id,part_id,kind,filename,mime,blob_id,state) VALUES('gmail','part',?,'1','attachment','记录.txt','text/plain','part','available')"
  ).run(c.msg.id)
  c.grant()
  const v = embedding(c)
  const opt = { mode: 'custom', after: c.now - 2 * 86400000 }
  const estimate = await v.quote(opt)
  await v.build(opt)
  await c.find('R03')
  c.backend.close()
  assert.equal(estimate.unique, 1024)
  const amount = n - db.prepare('SELECT count(*) FROM messages').pluck().get()
  const index = openDatabase({ ...vault, fresh: false }, 'search', schema)
  const rows = [
    '王敏 复核 项目 施工 通知 现场 进度',
    '合同 仓库 入库 数量 核对 invoice',
    '港口 压缩机 仓库 检查 排班 维修',
    '施工 现场 安全 设备 交接 计划'
  ]
  const startID = 10000
  const batch = 10000
  db.exec('CREATE TEMP TABLE corpus(k INTEGER PRIMARY KEY,body TEXT)')
  const insert =
    db.prepare(`WITH RECURSIVE numbers(i) AS (SELECT ? UNION ALL SELECT i+1 FROM numbers WHERE i<?)
 INSERT INTO messages(account_id,id,headers_json,subject,sender,recipients_json,received_at,plain,clean_text,content_state) SELECT 'gmail','bulk'||cast(i as integer),'{}','归档记录','sender@example.test','{"to":["gmail@example.test"],"cc":[]}',i,body,body,'complete' FROM numbers JOIN corpus ON corpus.k=i%4`)
  const max = index.prepare('SELECT max(rowid) FROM documents').pluck().get()
  index.exec('CREATE TEMP TABLE tokens(k INTEGER PRIMARY KEY,body TEXT)')

  rows.forEach((r, i) => {
    const body = (r + '。 ').repeat(3)
    assert.equal(exactKeys(body).size, 0)
    db.prepare('INSERT INTO corpus VALUES(?,?)').run(i, body)
    index.prepare('INSERT INTO tokens VALUES(?,?)').run(i, terms(body).join(' '))
  })
  const docs =
    index.prepare(`WITH RECURSIVE numbers(i) AS (SELECT ? UNION ALL SELECT i+1 FROM numbers WHERE i<?)
 INSERT INTO documents SELECT i+?,'gmail','bulk'||cast(i as integer),'message','body',1,'{}' FROM numbers`)
  const fts = index.prepare(
    `INSERT INTO terms(rowid,sender,subject,body,translation,filenames,extracted) SELECT d.rowid,?,?,t.body,'','','' FROM documents d JOIN tokens t ON t.k=(d.rowid-?)%4 WHERE d.rowid BETWEEN ? AND ? ORDER BY d.rowid`
  )
  for (let i = 0; i < amount; i += batch) {
    const start = startID + i,
      end = startID + Math.min(i + batch, amount) - 1
    insert.run(start, end)
    index.transaction(() => {
      docs.run(start, end, max)
      fts.run(
        terms('sender@example.test gmail@example.test').join(' '),
        terms('归档记录').join(' '),
        max,
        start + max,
        end + max
      )
    })()
  }
  assert.equal(index.prepare('SELECT count(*) FROM documents').pluck().get(), n)
  assert.equal(index.prepare('SELECT count(*) FROM terms').pluck().get(), n)
  index.close()
  const report = {
    n,
    seedMs: performance.now() - begin,
    bodyBytes: db.prepare('SELECT sum(length(cast(plain as blob))) FROM messages').pluck().get(),
    attachmentBytes: payload.length,
    coreBytes: fileSize(join(dir, 'core.db')),
    textBytes: fileSize(join(dir, 'search.db')),
    vectorBytes: fileSize(join(v.path('gmail', 'device'), 'vector.db')),
    vector: { ...estimate, estimateId: undefined },
    measures: {},
    externalCalls: 0,
    realCost: 0
  }
  console.log(n, 'loaded', report.seedMs)
  let backend,
    mode,
    fill = 0
  const reopen = () => {
    backend?.close()
    backend = localSearch(db, { ...vault, key: Buffer.from(vault.key) }, schema, () => false)
  }
  const backfill = db.prepare(
    `INSERT INTO index_changes(account_id,object_key,revision,op) SELECT account_id,id,revision,'upsert' FROM messages WHERE rowid BETWEEN ? AND ?`
  )
  const query = async (input) => {
    if (mode === 'cold' || !backend) reopen()
    if (mode === 'backfill') {
      const offset = 100 + fill * 32
      backfill.run(offset, offset + 31)
      fill++
    }
    const r = await backend.dispatch({ kind: 'search:query', input: searchInput.parse(input) })
    if (!r.ok) throw Error(r.error.code)
    return { ok: true, value: searchOutput.parse(r.value) }
  }
  const page = await workspace(query)
  try {
    const iterations = Number(process.env.RELAY_REPEAT ?? 10)
    for (mode of ['cold', 'warm', 'backfill']) {
      report.measures[mode] = {}
      for (const [kind, items] of Object.entries(classes)) {
        const cpu = process.cpuUsage(),
          at = performance.now()
        const samples = await screen(page, Array.from({ length: iterations }, () => items).flat())
        const delta = process.cpuUsage(cpu)
        const goal =
          mode === 'warm'
            ? n === 100000
              ? kind === 'number'
                ? 100
                : 300
              : n === 500000 && kind === 'common'
                ? 500
                : null
            : null
        const ms = p95(samples.map((x) => x.ms))
        const unexpected = samples.filter((s, i) =>
          items.indexOf(s.text) === 9 || s.text === '缺席' || s.text === 'MEP-B9-R09'
            ? s.hits > 0
            : !s.hits
        )
        report.measures[mode][kind] = {
          p95: ms,
          goal,
          deviation: goal ? ms - goal : null,
          cpuCores: (delta.system + delta.user) / 1000 / (performance.now() - at),
          rss: process.memoryUsage().rss,
          unexpected,
          samples
        }
        console.log(n, mode, kind, ms, 'unexpected', unexpected.length)
      }
    }
    report.backfilled = fill * 32
    report.pending = db.prepare('SELECT count(*) FROM index_changes WHERE text_done=0').pluck().get()
    report.quality = await quality({ ...c, backend }, v, ids)
    const repeated = await quality({ ...c, backend }, v, ids)
    assert.equal(report.quality.top5, repeated.top5)
    report.vectorWithFusionMs = [...report.quality.records, ...repeated.records].map((r) => r.ms)
    report.vectorWithFusionP95 = p95(report.vectorWithFusionMs)
    report.usage = db.prepare('SELECT count(*) calls,sum(cost_micro) micro FROM ai_usage').get()
    console.log(n, 'quality', report.quality.top5, report.vectorWithFusionP95)
    data.tiers.push(report)
    writeFileSync(output, JSON.stringify(data, null, 2))
  } finally {
    await page.close()
    backend?.close()
    v.close()
    for (const f of cleanup) await f()
  }
}
try {
  for (const n of (process.env.RELAY_SIZES ?? '10000,100000,500000').split(',').map(Number))
    await tier(n)
} finally {
  await browser.close()
}
