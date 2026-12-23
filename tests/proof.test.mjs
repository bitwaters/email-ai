import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './write-store.mjs'
import { assistant, preferences } from '../src/worker/ai/assistant.ts'
import { simulate } from '../src/worker/ai/simulated.ts'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { inspectSend } from '../src/worker/writing/check.ts'
import { compare } from '../src/shared/proof.ts'
import { omissions } from '../src/shared/intent.ts'
import { change } from '../src/worker/ai/memory.ts'
const req = (draft, opts = {}) => ({
  draft,
  task: 'translate',
  target: 'en',
  modelRef: 'device',
  jobId: crypto.randomUUID(),
  ...opts
})
test('3.8b/c/e/f 回译独立、原稿版本约束、局部母语调整仅返回外语建议', async (t) => {
  const { db, d } = fixture(t)
  preferences(db, 'gmail', { ...preferences(db, 'gmail'), enabled: true })
  change(db, {
    accountId: 'gmail',
    action: 'save',
    item: { scope: 'account', name: '', category: 'term', text: '私有术语', localOnly: true }
  })
  const calls = []
  const w = assistant(db, async (id, input) => {
    calls.push(input)
    return { candidate: simulate(id, input) }
  })
  const nodes = d.editor.doc.content
  nodes[0].content[0].text = 'Please continue construction according to R3.'
  nodes[0].content[0].marks = [{ type: 'bold' }]
  nodes.push({ type: 'paragraph', content: [{ type: 'text', text: 'MEP-B2-R03 2.40 m 15 kW' }] })
  const draft = saveDraft(db, d)
  const r = req(draft, { task: 'reverse', instruction: '仅内部备注', target: 'zh-CN', tone: 'flexible' })
  const back = await w.suggest(r)
  assert.deepEqual(Object.keys(calls[0]).sort(), ['blocks', 'maxOutput', 'structured', 'target', 'task'])
  assert.doesNotMatch(JSON.stringify(calls[0]), /私有|隐藏|备注|林工/)
  assert.match(back.changes[0].replacement, /继续按 R3/)
  const { from, to } = back.changes[0]
  const next = await w.suggest(
    req(draft, { task: 'revise', range: { from, to }, instruction: '请在周五前反馈复核意见，谢谢。' })
  )
  assert.equal(next.changes.length, 1)
  assert.match(next.changes[0].replacement, /before Friday/)
  assert.ok(!calls[1].blocks[0].text.includes('R03'))
  assert.deepEqual(loadDraft(db, draft).editor.doc, d.editor.doc)
  const back2 = req(draft, { task: 'reverse', target: 'zh-CN' })
  await w.suggest(back2)
  nodes[1].content[0].text = '手工改稿'
  const newer = saveDraft(db, { ...d, revision: 1 })
  assert.throws(() => w.locate({ ...back2, draft: newer }), /STALE/)
})
test('3.8a/d C01 C05 C06 C09 C11 C12 错数、计税、条件、虚构附件，标准提示与严格拦截', async (t) => {
  const { db, d, vault } = fixture(t)
  preferences(db, 'gmail', { ...preferences(db, 'gmail'), enabled: true })
  const original = '待业主确认后执行，预计周五完成。按含税总额 8%，200 箱。'
  d.privateState.proofSource = original
  d.editor.doc.content[0].content[0].text = '已批准，保证周五完工。80%，20 箱。请见附件'
  const draft = saveDraft(db, d)
  const a = await inspectSend(db, vault, draft, false)
  assert.ok(!a.risks.some((r) => r.blocking))
  assert.match(a.detail, /含税/)
  assert.match(a.detail, /批准/)
  assert.match(a.detail, /承诺/)
  assert.match(a.detail, /附件/)
  const b = await inspectSend(db, vault, draft, true)
  assert.ok(b.risks.filter((x) => x.blocking).length >= 4)
  assert.doesNotMatch(b.detail, /已核验/)
  d.editor.doc.content[0].content[0].text = original
  const c = await inspectSend(db, vault, saveDraft(db, { ...d, revision: 1 }), true)
  assert.equal(c.risks.filter((x) => x.blocking).length, 0)
  assert.deepEqual(omissions('500 pièces CIF Marseille et 3 échantillons couleur', '色卡可以下周寄出'), [
    '500 件报价'
  ])
  assert.deepEqual(omissions('EORI and signed invoice', 'EORI'), ['签章发票'])
  assert.ok(compare('按含税总价 8% 计算', '按不含税总价 8% 计算').some((x) => x.includes('含税')))
  assert.ok(
    compare('Please reply before Thursday', 'Please reply before Tuesday').some((x) =>
      x.includes('周四')
    )
  )
  assert.deepEqual(compare('请在周四前回复。', 'Please reply before Thursday.'), [])
  assert.deepEqual(compare('周四前回复', 'Répondez avant jeudi.'), [])
  assert.deepEqual(compare('按含税总价 8% 计算', 'Remise de 8 % sur le montant TTC'), [])
  assert.ok(compare('AWB 8829104，48 小时，€35', 'AWB 8829104，48 小时，USD 35').length)
  assert.ok(compare('R4 尚未获准施工，继续按 R3 施工', 'R4 已批准，按 R3 施工').length)
  assert.ok(compare('李工负责 2026-05-02 10:30 UTC+8', '王工负责 2026-05-02 10:30 UTC+7').length)
  const w = assistant(db, async (id, input) => ({
    candidate: {
      kind: 'translation',
      pairs: [{ blockId: 'p1', translated: '已批准，保证周五完工。80%，20 箱。请见附件' }]
    }
  }))
  const candidate = await w.suggest(req({ accountId: d.accountId, id: d.id, revision: 2 }))
  assert.match(candidate.differences.join(' '), /附件/)
  assert.match(candidate.differences.join(' '), /含税/)
  assert.equal(
    loadDraft(db, { id: d.id, accountId: d.accountId }).editor.doc.content[0].content[0].text,
    original
  )
})
