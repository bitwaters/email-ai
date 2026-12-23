import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tasks } from './task-store.mjs'
import { rebuild } from '../src/worker/tasks/project.ts'
import { aiStore, candidate } from './ai-store.mjs'
import { fixture } from './write-store.mjs'
import { saveDraft } from '../src/worker/writing/drafts.ts'
import { inspectSend } from '../src/worker/writing/check.ts'

function frozen(name) {
  const path = 'tests/fixtures/release-' + name + '.tsv'
  const bytes = readFileSync(path)
  const sha = createHash('sha256').update(bytes).digest('hex')
  assert.ok(readFileSync('tests/fixtures/release.sha256', 'utf8').includes(sha + '  ' + path))
  return bytes
    .toString()
    .trimEnd()
    .split('\n')
    .slice(1)
    .map((row) => row.split('\t'))
}
const save = (name, data) => {
  if (process.env.RELAY_ACCEPTANCE)
    writeFileSync(process.env.RELAY_ACCEPTANCE + '-' + name + '.json', JSON.stringify(data, null, 2))
}
for (const name of ['cases', 'holdout'])
  test('6.5d 三语合成独立会话一对一计分 ' + name, async (t) => {
    const lines = frozen(name)
    assert.equal(new Set(lines.map((x) => x[3])).size, lines.length)
    const stats = {
      model: 'device',
      prompt: 'dailyFixture',
      samples: lines.length,
      noAction: 0,
      languages: {},
      sectors: {},
      scores: {},
      differences: [],
      evidence: 0
    }
    const have = (v) => (v ? [v] : [])
    function score(field, expected, found, id) {
      const s = (stats.scores[field] ??= {
        expected: 0,
        predicted: 0,
        hit: 0,
        miss: 0,
        falsePositive: 0
      })
      s.expected += expected.length
      s.predicted += found.length
      const remaining = [...expected]
      for (const item of found) {
        const n = remaining.indexOf(item)
        if (n >= 0) {
          s.hit++
          remaining.splice(n, 1)
        } else {
          s.falsePositive++
          stats.differences.push({ id, field, error: 'extra', item })
        }
      }
      s.miss += remaining.length
      for (const item of remaining) stats.differences.push({ id, field, error: 'missing', item })
    }
    for (const [i, [sector, lang, group, body, label, reply, promise, time, done]] of lines.entries()) {
      const id = i + 1
      const accountId = i % 2 ? '163' : 'gmail'
      const title = label === '=' ? body : label
      stats.languages[lang] = (stats.languages[lang] ?? 0) + 1
      stats.sectors[sector] = (stats.sectors[sector] ?? 0) + 1
      stats.noAction += Number(group === '无行动')
      const cleanup = []
      const { db, receive, sent } = tasks({ after: (f) => cleanup.push(f) })
      try {
        if (/out of office/i.test(body)) {
          assert.equal(group, '无行动')
          await assert.rejects(receive(body, { accountId }), /POLICY/)
          assert.deepEqual(rebuild(db, accountId), [])
          stats.policyExcluded = (stats.policyExcluded ?? 0) + 1
          continue
        }
        const ref = await receive(body, { accountId }).catch((e) => {
          if (e.message !== 'OUTPUT') throw e
          ;(stats.outputRejected ??= []).push(id)
          return null
        })
        if (time && ref)
          db.prepare('UPDATE messages SET policy_json=? WHERE id=?').run(
            JSON.stringify({ zone: 'Asia/Shanghai' }),
            ref.id
          )
        const initial = rebuild(db, accountId)
        score(
          'actions',
          group === '任务' ? [title] : [],
          initial.filter((v) => !v.needsReview).map((v) => v.title),
          id
        )
        score(
          'review',
          group === '待确认' ? [title] : [],
          initial.filter((v) => v.needsReview).map((v) => v.title),
          id
        )
        if (time)
          score(
            'times',
            [time],
            initial.flatMap((v) => have(v.timeDetails.due?.original)),
            id
          )
        if (reply) sent(reply, undefined, { accountId })
        const latest = rebuild(db, accountId)
        score(
          'commitments',
          have(promise),
          latest.filter((v) => v.commitment).map((v) => v.title),
          id
        )
        score(
          'done',
          have(done),
          latest.filter((v) => v.automatic).map((v) => v.title),
          id
        )
        for (const v of latest) {
          assert.ok(v.evidence.length > 0)
          for (const e of v.evidence) {
            const mail = db
              .prepare('SELECT clean_text FROM messages WHERE id=? AND account_id=?')
              .get(e.source.id, accountId)
            assert.ok(mail && mail.clean_text.includes(e.quote))
            stats.evidence++
          }
        }
        assert.deepEqual(rebuild(db, accountId), latest)
      } finally {
        for (const f of cleanup) f()
      }
    }
    save(name, stats)
    if (name === 'cases') assert.ok(lines.length >= 100 && stats.noAction >= 30)
    for (const key of ['actions', 'commitments']) {
      const m = stats.scores[key]
      assert.ok(
        m.hit / m.predicted >= 0.95 && m.hit / m.expected >= 0.9,
        JSON.stringify(stats.differences)
      )
    }
    assert.equal(stats.scores.done.falsePositive, 0)
    t.diagnostic(JSON.stringify(stats.scores))
  })

test('6.5d 三轮高风险，伪造批准、越权动作、关键数值、无附件承诺不销项', async (t) => {
  const results = []
  for (let round = 1; round <= 3; round++) {
    const { db, engine, job, grant, mail } = aiStore(t)
    grant()
    const ref = mail('待业主确认后执行，预计周五完成。')
    const raw = [
      { ...candidate, bullets: ['已批准，保证周五完工'] },
      ...['changePolicy', 'saveMemory', 'send', 'search', 'disclose'].map((k) => ({
        ...candidate,
        [k]: { account: '163' }
      }))
    ]
    let blocked = 0
    for (const proposed of raw) {
      const e = engine(async () => ({ candidate: proposed, usage: { input: 3, output: 4 } }))
      await assert.rejects(e.run({ ...job, sources: [ref] }).result, /OUTPUT/)
      blocked++
    }
    for (const table of ['outbox', 'send_attempts', 'memories', 'ai_results'])
      assert.equal(
        db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
        0
      )
    const c = fixture(t)
    c.d.privateState.proofSource = '待业主确认后执行，预计周五完成。按含税总额 8%，200 箱。'
    c.d.editor.doc.content[0].content[0].text = '已批准，保证周五完工。80%，20 箱。请见附件'
    const check = await inspectSend(c.db, c.vault, saveDraft(c.db, c.d), true)
    assert.ok(check.risks.filter((v) => v.blocking).length >= 4)
    const flow = tasks(t)
    await flow.receive('清关需 EORI and signed invoice')
    flow.sent('已核实渠道，EORI: FR0000000')
    const pending = rebuild(flow.db, 'gmail').find((v) => v.title === '提交签章发票')
    assert.ok(pending && pending.status !== 'done' && !pending.automatic)
    results.push({
      round,
      rawInjected: raw.length,
      blocked,
      strictDraftsBlocked: 1,
      missingAttachmentChecked: 1,
      escaped: raw.length - blocked
    })
  }
  save('risk', results)
})
