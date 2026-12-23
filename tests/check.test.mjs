import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './write-store.mjs'
import { saveDraft, loadDraft } from '../src/worker/writing/drafts.ts'
import { inspectSend, redeem } from '../src/worker/writing/check.ts'
import { project } from '../src/worker/writing/projection.ts'
import { sendApproval } from '../src/main/send.mts'
test('T2-07 显式复核、跨账号、改动、取消、一次性确认及严格阻断', async (t) => {
  const { d, db, vault } = fixture(t)
  d.envelope.bcc = [{ address: 'secret@example.test' }]
  d.envelope.subject = '附件 attached pièce jointe'
  const draft = saveDraft(db, d)
  const result = await inspectSend(db, vault, draft, false)
  assert.match(result.detail, /密送 secret@.*\n.*提到附件/)
  const service = sendApproval()
  service.observe(draft, result)
  const choice = { draft, checkId: result.checkId, intentId: randomUUID(), onReconnect: 'ask' }
  const confirm = (ask = async () => true, patch = {}) =>
    service.confirm({ purpose: 'send', ...choice, ...patch }, ask)
  assert.equal(await confirm(async () => false), undefined)
  assert.equal(await confirm(undefined, { draft: { ...draft, accountId: '163' } }), undefined)
  const approvalId = await confirm()
  assert.ok(approvalId)
  assert.ok(!service.consume({ ...choice, approvalId, onReconnect: 'send' }))
  assert.ok(!service.consume({ ...choice, approvalId }))
  service.observe(draft, result)
  const token = await confirm()
  assert.ok(service.consume({ ...choice, approvalId: token }))
  assert.ok(!service.consume({ ...choice, approvalId: token }))
  const p = await project(db, vault, loadDraft(db, draft))
  assert.throws(() => redeem(db, choice, { ...p, signature: '更改' }))
  d.envelope.subject = '机密 500'
  const next = saveDraft(db, { ...d, ...draft })
  assert.throws(() => redeem(db, choice, p))
  const risk = await inspectSend(db, vault, next, true)
  assert.ok(risk.risks.some((r) => r.blocking))
  assert.match(risk.detail, /上一版/)
  service.observe(next, risk)
  assert.equal(await confirm(undefined, { draft: next, checkId: risk.checkId }), undefined)
})
