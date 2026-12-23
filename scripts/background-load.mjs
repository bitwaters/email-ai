// Counters are read from disposable mail, search and outbox stores; no production profile.
import { statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait, setImmediate as yieldTurn } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { fixture } from '../tests/write-store.mjs'
import { tasks } from '../tests/task-store.mjs'
import { queue, wire, deliver, another } from '../tests/outbox-store.mjs'
import { localSearch } from '../src/worker/storage/local-search.ts'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { schema } from '../tests/search-store.mjs'
const clean = []
const t = { after: (f) => clean.push(f) }
const c = fixture(t)
const { db, vault } = c
const { put } = tasks(t, c)
const search = localSearch(db, { ...vault, key: Buffer.from(vault.key) }, schema, () => false)
const server = wire()
const samples = []
let start = performance.now(),
  cpu = process.cpuUsage()
function record(label) {
  const end = performance.now()
  const delta = process.cpuUsage(cpu)
  const bytes = ['core', 'search']
    .flatMap((n) =>
      ['', '-wal', '-shm'].map(
        (s) => statSync(join(vault.dir, n + '.db' + s), { throwIfNoEntry: false })?.size ?? 0
      )
    )
    .reduce((a, b) => a + b, 0)
  const retries = db
    .prepare(
      `SELECT (SELECT coalesce(sum(attempts),0) FROM sync_failures) sync,
 (SELECT count(*) FROM send_attempts WHERE attempt>1) send,
 (SELECT coalesce(sum(max(attempts-1,0)),0) FROM ai_jobs) ai,
 (SELECT coalesce(sum(max(attempts-1,0)),0) FROM pending_operations) remote`
    )
    .get()
  assert.deepEqual(retries, { sync: 0, send: 0, ai: 0, remote: 0 })
  samples.push({
    label,
    ms: end - start,
    cores: (delta.user + delta.system) / 1000 / (end - start),
    bytes,
    rss: process.memoryUsage().rss,
    retries
  })
  start = end
  cpu = process.cpuUsage()
}
try {
  await wait(1000)
  record('idle')
  const fill = db.transaction((offset) => {
    for (let i = offset; i < offset + 100; i++) put('工程检查记录批次 ' + i)
  })
  for (let i = 0; i < 10000; i += 100) {
    fill(i)
    await yieldTurn()
  }
  record('backfill')
  const saveMs = []
  for (let round = 0; round < 4; round++) {
    const { item } = await queue(c, another(c.d))
    const rebuilding = search.dispatch({
      kind: 'search:index',
      input: { accountIds: ['gmail', '163', 'graph'], action: 'rebuildText' }
    })
    for (let i = 0; i < 25; i++) {
      await yieldTurn()
      const before = performance.now()
      const v = saveDraft(db, another(c.d))
      assert.equal(loadDraft(db, v).envelope.subject, c.d.envelope.subject)
      saveMs.push(performance.now() - before)
    }
    assert.equal((await deliver(c, item, server)).state, 'accepted')
    assert.ok((await rebuilding).ok)
    record('index-write-' + (round + 1))
  }
  assert.equal(server.sink.messages.length, 4)
  for (let i = 0; i < 3; i++) {
    await wait(1500)
    record('idle-after')
  }
  writeFileSync(
    process.argv[2],
    JSON.stringify({ samples, saveMs, seeded: 10000, delivered: server.sink.messages.length }, null, 2)
  )
} finally {
  search.close()
  for (const f of clean) f()
}
