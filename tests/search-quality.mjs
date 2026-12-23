import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { searchOutput } from '../src/shared/search.ts'
import { explore } from '../src/worker/search/explore.ts'
export function fixtures() {
  for (const line of readFileSync('tests/fixtures/search.sha256', 'utf8').trim().split('\n')) {
    const [sha, file] = line.split('  ')
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), sha)
  }
  return {
    corpus: JSON.parse(readFileSync('tests/fixtures/search-corpus.json')),
    ...JSON.parse(readFileSync('tests/fixtures/search-questions.json'))
  }
}
export async function quality(c, v, ids) {
  const ask = explore(c.db, c.backend, v)
  const records = []
  for (const { text, expected, negative } of fixtures().questions) {
    const query = c.request(text, { limit: 10 })
    const start = performance.now()
    const r = await ask({ kind: 'search:more', input: query })
    assert.ok(r.ok)
    const top = searchOutput.parse(r.value).items.map((h) => ids.get(h.source.id) ?? 'other')
    const coverage = (n) => expected.filter((id) => top.slice(0, n).includes(id)).length
    records.push({
      text,
      expected,
      negative,
      top,
      first5: coverage(5),
      first10: coverage(10),
      ms: performance.now() - start
    })
  }
  const multi = records.filter((r) => r.expected.length > 1)
  const sum = (key) => multi.reduce((n, r) => n + r[key], 0)
  const count = multi.reduce((n, r) => n + r.expected.length, 0)
  return {
    top5: records.filter((r) => r.first5).length,
    multi: multi.length,
    totalTargets: count,
    covered5: sum('first5'),
    covered10: sum('first10'),
    records
  }
}
