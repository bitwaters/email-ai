import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailStore, openCore, where } from './mail-store.mjs'
import { identityStore } from '../src/worker/mail/identity.ts'
import { sampleMail } from '../src/worker/mail/sample-mail.ts'
import { summaries } from '../src/worker/ai/brief.ts'
import { preferences } from '../src/worker/ai/assistant.ts'
import { simulate } from '../src/worker/ai/simulated.ts'
import { setPolicy } from '../src/worker/ai/access.ts'
const accountId = 'gmail'
function start(t) {
  const f = mailStore(t)
  const { db } = f,
    now = Date.now()
  const { store } = identityStore(db)
  const rows = sampleMail({ provider: 'gmail', address: 'cases@example.test', created_at: now }).get(
    'inbox'
  )
  const refs = rows.map(({ mail, uid }) => ({
    accountId,
    id: store(where(accountId, uid), mail),
    revision: 1
  }))
  const calls = []
  const answer = async (id, payload) => {
    calls.push(payload)
    return { candidate: simulate(id, payload), usage: { input: 30, output: 20 } }
  }
  const enable = () => preferences(db, accountId, { ...preferences(db, accountId), enabled: true })
  return { ...f, store, rows, refs, calls, answer, enable }
}
test('3.6d–i C01 合并、C07 轻量、C09 复核与施工依据，撤权和无效输出', async (t) => {
  const { db, rows, refs, calls, answer, enable } = start(t)
  const run = summaries(db, answer)
  await assert.rejects(run(refs[0]), /POLICY/)
  assert.equal(calls.length, 0)
  enable()
  const a = await run(refs[0])
  assert.equal(calls.length, 1)
  assert.equal(a.items.length, 3)
  assert.match(a.title, /发票/)
  assert.match(a.category, /财务/)
  for (const v of ['2026-0412', '8%', '含税', '200 箱', 'avant ce vendredi', 'mercredi prochain'])
    assert.ok(a.bullets.join('').includes(v))
  for (const item of a.items)
    for (const e of item.evidence) assert.ok(rows[0].mail.text.includes(e.quote))
  const b = await run(refs[1])
  assert.equal(b.items.length, 0)
  assert.equal(b.bullets.length, 0)
  assert.doesNotMatch(b.title, /待付|请付款/)
  const c = await run(refs[2])
  assert.match(c.bullets.join(''), /R4 尚未获准施工.*按 R3 施工/)
  assert.doesNotMatch(JSON.stringify(c), /R3 已批准/)
  assert.equal(db.prepare("SELECT count(*) FROM ai_results WHERE kind='analysis'").pluck().get(), 3)
  for (const [i, title] of [
    [0, '发票 80% 不含税'],
    [1, '请付款'],
    [2, 'R3 已批准']
  ]) {
    setPolicy(db, accountId, { model: 'device-b' })
    const bad = summaries(db, async (id, p) => ({ candidate: { ...simulate(id, p), title } }))
    await assert.rejects(bad(refs[i]), /OUTPUT/)
  }
  setPolicy(db, accountId, { analysis: false })
  await assert.rejects(run(refs[0]), /POLICY/)
  assert.equal(calls.length, 3)
})
test('3.6g 同一 Gmail 多标签、移动、重启均不增加任务、调用或账单，撤权拒绝缓存', async (t) => {
  const { db, vault, refs, store, rows, calls, answer, enable } = start(t)
  enable()
  const ref = refs[0],
    run = summaries(db, answer)
  const count = (d) =>
    ['ai_jobs', 'ai_usage', 'ai_results'].map((tab) =>
      d
        .prepare('SELECT count(*) FROM ' + tab)
        .pluck()
        .get()
    )
  const [one, two] = await Promise.all([run(ref), run(ref)])
  assert.deepEqual(one, two)
  assert.equal(store(where(accountId, 70, 'project'), rows[0].mail), ref.id)
  await run(ref)
  db.prepare("UPDATE message_locations SET active=0 WHERE message_id=? AND folder_id='inbox'").run(
    ref.id
  )
  db.prepare('UPDATE messages SET local_archived=1,revision=revision+1 WHERE id=?').run(ref.id)
  await assert.rejects(run(ref), /POLICY/)
  ref.revision = db.prepare('SELECT revision FROM messages WHERE id=?').pluck().get(ref.id)
  assert.equal(ref.revision, 3)
  await run(ref)
  assert.deepEqual(count(db), [1, 1, 1])
  db.close()
  const fresh = openCore({ ...vault, fresh: false })
  try {
    const again = summaries(fresh, answer)
    assert.equal((await again(ref)).source.revision, 3)
    assert.deepEqual(count(fresh), [1, 1, 1])
    assert.equal(calls.length, 1)
    fresh
      .prepare('UPDATE messages SET clean_text=clean_text||?,revision=revision+1 WHERE id=?')
      .run('\n补充资料', ref.id)
    ref.revision++
    await again(ref)
    assert.equal(calls.length, 2)
    setPolicy(fresh, accountId, { restrictions: [{ kind: 'folder', id: 'project', level: 'deny' }] })
    await assert.rejects(again(ref), /POLICY/)
    assert.equal(calls.length, 2)
  } finally {
    fresh.close()
  }
})
