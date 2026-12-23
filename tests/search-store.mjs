import { aiStore } from './ai-store.mjs'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { localSearch } from '../src/worker/storage/local-search.ts'
import { searchInputs, searchOutputs } from '../src/shared/search.ts'
export const schema = readFileSync(
  new URL('../src/worker/storage/search-v1.sql', import.meta.url),
  'utf8'
)
export function suite(t) {
  const c = aiStore(t)
  const backend = localSearch(c.db, { ...c.vault, key: Buffer.from(c.vault.key) }, schema, () => false)
  t.after(() => backend.close())
  const request = (text, options = {}) => ({
    text,
    queryId: crypto.randomUUID(),
    localOnly: true,
    accountIds: ['gmail'],
    ...options
  })
  async function call(method, params) {
    const kind = 'search:' + method
    const op = { kind, input: searchInputs[kind].parse(params) }
    const result = ['query', 'index'].includes(method) ? await backend.dispatch(op) : backend.saved(op)
    assert.ok(result.ok, JSON.stringify(result.error))
    return searchOutputs[kind].parse(result.value)
  }
  return { ...c, backend, request, call, find: (text, options) => call('query', request(text, options)) }
}
