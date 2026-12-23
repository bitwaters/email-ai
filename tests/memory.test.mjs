import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { aiStore } from './ai-store.mjs'
import { openCore } from './mail-store.mjs'
import { change, history, records, rememberBehavior } from '../src/worker/ai/memory.ts'
import { archive, inspectArchive } from '../src/worker/ai/archive.ts'
import { policy } from '../src/worker/ai/access.ts'
import { daily, restorePoint } from '../src/worker/storage/daily.ts'
import { config, totals } from '../src/worker/ai/budget.ts'
const item = {
  category: 'term',
  scope: 'account',
  text: 'RFI 统一为技术澄清单',
  localOnly: true,
  name: ''
}
const save = (db, patch = {}, accountId = 'gmail') =>
  change(db, { accountId, action: 'save', item: { ...item, ...patch } })
const act = (db, target, action, patch = {}, approved = true) =>
  change(db, { accountId: 'gmail', target, action, ...patch }, approved)
test('T3-06 八类生命周期、纠错回滚、失效与删除，来源和确认', (t) => {
  const { db, msg, vault } = aiStore(t)
  const term = save(db)
  const changed = act(db, term, 'correct', { text: 'RFI 统一为设计问询单' })
  assert.equal(changed.revision, 2)
  assert.throws(() => act(db, term, 'expire'), /CONFLICT/)
  const back = act(db, changed, 'rollback', { to: 1 })
  assert.equal(back.text, item.text)
  assert.deepEqual(
    history(db, 'gmail', term.id).map((n) => n.revision),
    [3, 2, 1]
  )
  assert.equal(history(db, '163', term.id).length, 0)
  for (const [category, scope, name] of [
    ['identity', 'account', ''],
    ['style', 'global', ''],
    ['contact', 'contact', 'wang@example.test'],
    ['project', 'project', 'B2'],
    ['decision', 'account', ''],
    ['progress', 'account', ''],
    ['session', 'session', 'draft-A']
  ]) {
    const n = save(db, {
      category,
      scope,
      name,
      text: category + ' 复核',
      ...(category === 'decision' ? { source: msg } : {})
    })
    if (!['style', 'session'].includes(category)) {
      assert.equal(n.state, 'pending')
      assert.throws(() => act(db, n, 'confirm', {}, false), /POLICY/)
      act(db, n, 'confirm')
    }
  }
  assert.equal(records(db, 'gmail').length, 8)
  assert.equal(records(db, '163').length, 1)
  assert.equal(db.prepare("select count(*) from memories where category='session'").pluck().get(), 0)
  act(db, back, 'expire')
  assert.equal(records(db, 'gmail').find((n) => n.id === term.id).state, 'expired')
  const expired = history(db, 'gmail', term.id)[0]
  assert.throws(() => act(db, expired, 'delete', {}, false), /POLICY/)
  act(db, expired, 'delete')
  assert.deepEqual(history(db, 'gmail', term.id), [])
  assert.equal(records(db, 'gmail').length, 7)
  assert.equal(readFileSync(join(vault.dir, 'core.db-wal')).includes(Buffer.from('设计问询单')), false)
})
test('C10 重要事实与行为只能建议，反复收到未批准说法不能建立审批依据', (t) => {
  const { db, mail } = aiStore(t)
  const msg = mail('R4 未获准，仍按 R3 施工')
  const fact = { ...item, source: msg, text: 'R4 已批准', category: 'decision' }
  for (let i = 0; i < 3; i++)
    assert.throws(
      () => change(db, { accountId: 'gmail', action: 'save', item: fact }, false, 'mail'),
      /POLICY/
    )
  assert.equal(rememberBehavior(db, 'gmail', item, 1), undefined)
  const suggested = rememberBehavior(db, 'gmail', item, 2)
  assert.equal(suggested.state, 'pending')
  assert.equal(rememberBehavior(db, 'gmail', item, 4).id, suggested.id)
  act(db, suggested, 'reject')
  assert.equal(records(db, 'gmail').length, 0)
  const original = mail('业主正式批准按 B2 R3 施工')
  const pending = save(db, { category: 'decision', text: '正式批准按 B2 R3 施工', source: original })
  const confirmed = act(db, pending, 'confirm')
  assert.equal(confirmed.source.id, original.id)
  db.prepare("UPDATE messages SET content_state='removed' WHERE id=?").run(original.id)
  assert.equal(records(db, 'gmail')[0].state, 'suspended')
})
test('加密导出及独立设备恢复，错误密钥、篡改、错账号、旧计划、重复导入与冲突', (t) => {
  const a = aiStore(t),
    b = aiStore(t)
  const key = randomBytes(32)
  const n = save(a.db)
  save(a.db, { category: 'session', scope: 'session', name: 'd', text: '临时要求' })
  const copy = archive(a.db, 'gmail', key)
  assert.equal(copy.count, 1)
  assert.equal(copy.bytes.includes(Buffer.from(item.text)), false)
  const load = (bytes = copy.bytes, k = key, acct = 'gmail') => inspectArchive(b.db, acct, bytes, k)
  assert.throws(() => load(copy.bytes, randomBytes(32)))
  assert.throws(() => load(copy.bytes, key, '163'))
  const broken = Buffer.from(copy.bytes)
  broken[15] ^= 1
  assert.throws(() => load(broken))
  const stale = load()
  save(b.db, { text: '本机保留内容' })
  assert.throws(() => stale.apply('gmail', stale.summary.planId), /POLICY/)
  const plan = load()
  assert.equal(plan.summary.count, 1)
  plan.apply('gmail', plan.summary.planId)
  assert.throws(() => plan.apply('gmail', plan.summary.planId))
  const restored = records(b.db, 'gmail').find((x) => x.origin === 'import')
  assert.equal(restored.state, 'pending')
  assert.equal(restored.localOnly, true)
  assert.equal(act(b.db, restored, 'confirm').text, n.text)
  assert.equal(load().summary.count, 0)
  act(a.db, n, 'correct', { text: 'A 已修改' })
  assert.equal(records(b.db, 'gmail').find((x) => x.id === restored.id).text, n.text)
})
test('2.5 C20 含本地记忆和费用的每日备份可独立恢复，禁用旧授权', async (t) => {
  const { db, vault, job, grant, engine } = aiStore(t)
  const n = save(db)
  grant({ disabledMemory: ['contact'], allowParts: ['grant-marker'] })
  await engine().run(job).result
  const root = { dir: join(vault.dir, 'snapshots'), key: randomBytes(32), fresh: false }
  const target = { dir: join(vault.dir, 'clone'), key: randomBytes(32), fresh: false }
  const b = daily(db, vault, root)
  const snapshot = await b.take()
  act(db, n, 'delete')
  await restorePoint(root, snapshot.id, target)
  const other = openCore(target)
  try {
    assert.equal(records(other, 'gmail')[0].text, n.text)
    assert.equal(totals(other).day, 200)
    assert.ok(config(other).reviewAt)
    assert.deepEqual(policy(other, 'gmail').config.disabledMemory, ['contact'])
    assert.equal(policy(other, 'gmail').config.enabled, false)
    assert.deepEqual(policy(other, 'gmail').config.allowParts, [])
    assert.equal(other.prepare('select sum(cloud_ai) from accounts').pluck().get(), 0)
    assert.equal(other.prepare('select count(*) from ai_results').pluck().get(), 0)
    assert.equal(records(db, 'gmail').length, 0)
  } finally {
    other.close()
  }
})
