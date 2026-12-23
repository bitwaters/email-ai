import * as vec from 'sqlite-vec'
import { vectors } from '../src/worker/search/vectors.ts'
import { range } from '../src/shared/search.ts'
import { setImmediate } from 'node:timers/promises'
import assert from 'node:assert/strict'
export function embedding(c, encoder) {
  const service = vectors(c.db, c.vault, (db) => vec.load(db), encoder)
  const use = (action, params = {}, ok = true) =>
    service.manage({ accountId: 'gmail', action, ...params }, ok)
  const quote = (opts = {}) => service.estimate(range.parse({ accountId: 'gmail', ...opts }))
  const finish = async () => {
    let status
    for (let i = 0; i < 5000; i++) {
      await setImmediate()
      status = use('status')
      if (status.phase !== 'running') break
    }
    assert.equal(status.phase, 'complete', JSON.stringify(status))
    return status
  }
  const build = async (opts = {}) => {
    const { estimateId } = await quote(opts)
    use('start', { estimateId })
    return finish()
  }
  return { ...service, quote, build, use, finish }
}
