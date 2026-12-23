import { test } from 'node:test'
import assert from 'node:assert/strict'
import { suite } from './search-store.mjs'
import { tasks } from './task-store.mjs'
import { timeline } from '../src/worker/search/timeline.ts'
import { searchOutputs } from '../src/shared/search.ts'
const reportCheck = (r) => searchOutputs['search:timeline'].parse(r)
test('5.3a–d C10 当前页、指定和关联，批准凭证撤销前后重算，不从记忆或其他账号推断', async (t) => {
  const c = suite(t)
  const { put, sent, db } = tasks(t, c)
  const first = put('B2 地下室 R4 仅供复核，尚未获准施工，继续按 R3 施工。')
  const commitment = sent('已收到 R4，周五前反馈复核意见。', 'client@example.test', {
    subject: 'Re: B2'
  })
  put('自动回复：周五前反馈复核意见。', { from: 'gmail@example.test', folder: 'sent' })
  put('请你周五前提交复核意见。')
  const last = put('B2 的 R5 请查收。')
  const approval = put('明确批准 B2 的 R3 施工。', { from: 'chief@example.test' })
  put('明确批准 B2 的 R9 施工。', { accountId: '163' })
  const api = timeline(db, c.backend)
  const plan = (scope, sources = [first], accountIds = ['gmail']) =>
    api.preview({ scope, sources, accountIds })
  const run = (p) => reportCheck(api.build(p.planId))
  assert.equal(run(plan('selection')).events.length, 1)
  assert.equal(run(plan('results', [first, last])).events.length, 2)
  assert.throws(() => plan('selection', [last], ['163']), /POLICY/)
  const related = () => plan('related')
  let result = run(related())
  assert.ok(result.open.some((s) => s.includes('正式批准证据不足')))
  assert(result.conclusions.some((v) => /最新收到 R5/.test(v.text)))
  assert(result.conclusions.some((v) => /指示.*R3/.test(v.text)))
  assert(result.events.every((e) => e.source.accountId === 'gmail'))
  const set = db.prepare('UPDATE messages SET policy_json=? WHERE id=?')
  set.run('{"verifiedApprover":true}', approval.id)
  result = run(related())
  const entry = result.conclusions.find((v) => v.text.includes('正式批准'))
  assert.equal(result.events[entry.citation].source.id, approval.id)
  const prev = related()
  set.run('{"verifiedApprover":true,"ai":"deny"}', approval.id)
  for (const get of [() => prev, related, () => plan('related', [first], ['gmail', '163'])]) {
    const after = run(get())
    assert(after.open.some((s) => s.includes('证据不足')))
    assert(!after.events.some((e) => e.source.id === approval.id))
    assert.equal(after.external, false)
  }
  assert.throws(() => run(prev), /POLICY/)
  assert.deepEqual(
    (await c.find('我什么时候承诺提交复核意见')).items.map((x) => x.source.id),
    [commitment.id]
  )
  assert.ok((await c.find('B2 最新收到哪版，哪版可施工')).items.some((x) => x.source.id === last.id))
  assert.equal(db.prepare('SELECT count(*) FROM ai_usage WHERE provider!=?').pluck().get('local'), 0)
})

test('5.3b 不同标段、冲突的指示与行政安排变化逐条引用，不把条件当批准', (t) => {
  const c = suite(t)
  const { put, db } = tasks(t, c)
  const refs = [
    put('A7 图纸请继续按 R2 施工。'),
    put('A7 图纸请继续按 R4 施工。'),
    put('明确批准 A7 的 R4 施工，前提是监理确认。'),
    put('培训改为周五下午三点。')
  ]
  db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run('{"verifiedApprover":true}', refs[2].id)
  const api = timeline(db, c.backend)
  const r = api.build(api.preview({ accountIds: ['gmail'], scope: 'selection', sources: refs }).planId)
  assert.match(r.open.join(' '), /A7 正式批准证据不足/)
  assert.match(r.open.join(' '), /有变化/)
  assert.equal(r.conclusions.filter((v) => v.text.includes('指示')).length, 2)
  assert.match(r.conclusions.at(-1).text, /周五/)
})
