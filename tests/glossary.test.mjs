import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './write-store.mjs'
import { saveDraft } from '../src/worker/writing/drafts.ts'
import { assistant, preferences } from '../src/worker/ai/assistant.ts'
import { glossary } from '../src/worker/ai/terms.ts'
import { simulate } from '../src/worker/ai/simulated.ts'
import { compare, facts } from '../src/shared/proof.ts'
test('3.8a/e 全局、账号、联系人、同级冲突、手改与导入字段隔离，保护固定值', async (t) => {
  const { db, d } = fixture(t)
  const accountId = 'gmail'
  preferences(db, accountId, { ...preferences(db, accountId), enabled: true })
  const g = glossary(db),
    run = (rows) => g({ accountId, action: 'preview', raw: JSON.stringify(rows) })
  const add = (rows) => {
    const plan = run(rows)
    assert.equal(g({ accountId, action: 'list' }).items.length, plan.items.length)
    return g({ accountId, action: 'apply', planId: plan.planId }).items
  }
  const term = { word: 'RFI', target: 'zh-CN', value: '澄清单' }
  const first = run([
    {
      ...term,
      scope: 'global',
      permission: true,
      apiKey: 'SECRET',
      model: 'https://secret.example',
      payment: 'IBAN fixture'
    },
    { ...term, value: '付款账户' },
    { ...term, value: 'https://secret.example' }
  ])
  assert.equal(first.preview.length, 1)
  assert.equal(first.skipped, 3)
  assert.throws(() => g({ accountId: '163', action: 'apply', planId: first.planId }))
  const items = g({ accountId, action: 'apply', planId: first.planId }).items
  assert.equal(items.length, 1)
  assert.doesNotMatch(
    JSON.stringify(db.prepare("SELECT * FROM rules WHERE kind='glossary'").all()),
    /SECRET|permission|付款|IBAN|https/
  )
  const calls = []
  const writer = assistant(db, async (id, input) => {
    calls.push(input)
    return { candidate: simulate(id, input) }
  })
  d.editor.doc.content[0].content[0].text = 'RFI /vat /bank https://example.test/a'
  const draft = saveDraft(db, d)
  const read = (choices) =>
    writer.suggest({
      draft,
      task: 'translate',
      jobId: crypto.randomUUID(),
      target: 'zh-CN',
      modelRef: 'device',
      choices
    })
  assert.match((await read()).changes[0].replacement, /澄清单 \/vat \/bank https:/)
  assert.doesNotMatch(JSON.stringify(calls), /\/vat|\/bank|example.test/)
  const other = g({
    accountId: '163',
    action: 'preview',
    raw: JSON.stringify([{ ...term, value: '技术核定单' }])
  })
  g({ accountId: '163', action: 'apply', planId: other.planId })
  await read()
  assert.equal(calls.length, 1)
  add([{ ...term, value: '工程问询' }])
  assert.match((await read()).changes[0].replacement, /工程问询/)
  assert.equal(g({ accountId: '163', action: 'list' }).items.length, 2)
  const both = add([{ ...term, value: '问询表' }])
  await assert.rejects(read(), /CONFLICT/)
  const picked = both.find((x) => x.value === '问询表').id
  assert.match((await read([picked])).changes[0].replacement, /问询表/)
  add([{ ...term, value: '技术澄清单', scope: 'contact', name: 'wang@example.test' }])
  const candidate = await read()
  assert.match(candidate.changes[0].replacement, /技术澄清单/)
  assert.throws(() => writer.locate({ draft, jobId: candidate.jobId, edits: ['技术澄清单'] }), /OUTPUT/)
  const bad = assistant(db, async () => ({
    candidate: { kind: 'translation', pairs: [{ blockId: 'p1', translated: '⟦F5⟧' }] }
  }))
  await assert.rejects(
    bad.suggest({
      draft,
      temporary: true,
      jobId: crypto.randomUUID(),
      task: 'translate',
      target: 'zh-CN',
      modelRef: 'device'
    }),
    /OUTPUT/
  )
})
test('C11、C06、C12 固定值、版本、承诺与条件差异', () => {
  const line = 'MEP-B2-R03 2.40 m 15 kW'
  assert.deepEqual(facts(line), facts(line.replace('15 kW', '15kW')))
  for (const item of ['1.5 kW', '150 kW', '-15 kW'])
    assert.ok(compare(line, line.replace('15 kW', item)).length)
  assert.ok(compare(line, line.replace('R03', 'R3')).length)
  assert.ok(compare('500 件报价', '最低订购 500 件').length)
  assert.ok(compare('待业主确认后执行，预计周五完成', '已批准，保证周五完工').length >= 3)
})
