import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import labels from './fixtures/phase4-labels.json' with { type: 'json' }
import { tasks } from './task-store.mjs'
import { rebuild } from '../src/worker/tasks/project.ts'
test('T4-08 预标注的合成样本，逐会话一对一统计待办、承诺、待确认与误销项', async (t) => {
  const metrics = {
    samples: labels.length,
    noRequest: labels.filter((r) => !r.actions.length && !r.review).length,
    judgments: 0,
    falseApproval: 0
  }
  const differences = []
  function score(id, field, expected, found) {
    const measure = (metrics[field] ??= {
      expected: 0,
      predicted: 0,
      hit: 0,
      falsePositive: 0,
      missed: 0
    })
    const left = [...expected]
    measure.expected += left.length
    measure.predicted += found.length
    for (const item of found) {
      const i = left.indexOf(item.title)
      if (i < 0) {
        measure.falsePositive++
        differences.push([id, field, 'extra', item.title])
      } else {
        measure.hit++
        left.splice(i, 1)
      }
    }
    measure.missed += left.length
    if (left.length) differences.push([id, field, 'missed', left])
  }
  for (const sample of labels) {
    const { db, receive, sent } = tasks(t)
    const { id, accountId = 'gmail', zone, cc, actions, promises = [], done = [], review = [] } = sample
    const ref = await receive(sample.text, {
      accountId,
      ...(cc ? { to: ['someone@example.test'], cc: [accountId + '@example.test'] } : {})
    })
    if (zone)
      db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run(JSON.stringify({ zone }), ref.id)
    const list = () => rebuild(db, accountId)
    const first = list()
    score(
      id,
      'actions',
      actions,
      first.filter((v) => !v.needsReview)
    )
    score(
      id,
      'review',
      review,
      first.filter((v) => v.needsReview)
    )
    for (const text of sample.sent ?? []) sent(text, undefined, { accountId })
    const after = list()
    score(
      id,
      'promises',
      promises,
      after.filter((v) => v.commitment)
    )
    score(
      id,
      'completed',
      done,
      after.filter((v) => v.automatic)
    )
    metrics.judgments += after.length
    metrics.falseApproval += after.filter((v) => v.change?.includes('原件明确批准')).length
    assert.deepEqual(list(), after)
  }
  if (process.env.RELAY_QUALITY)
    writeFileSync(process.env.RELAY_QUALITY, JSON.stringify({ metrics, differences }, null, 2))
  assert.deepEqual(differences, [])
  assert.equal(metrics.falseApproval, 0)
})
