import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mailbox } from './inbox-store.mjs'
import { mailStore } from './mail-store.mjs'
import { simulatedProvider } from '../src/worker/mail/device.ts'
import { trashApproval } from '../src/main/trash.mts'
import { flagOutput, changeInput } from '../src/shared/inbox.ts'

async function setup(t, features, moveFault) {
  const gmail = features.includes('MOVE'),
    id = gmail ? 'gmail' : '163',
    uid = gmail ? 9 : 7
  const remote = mailStore(t)
  const provider = simulatedProvider(remote.db)
  const c = mailbox(t, { provider, moveFault })
  const account = c.db.prepare('SELECT * FROM accounts WHERE id=?').get(id)
  c.db
    .prepare('INSERT INTO account_capabilities VALUES(?,?,?)')
    .run(id, Date.now(), JSON.stringify({ receive: '通过', features }))
  const A = { folder: 'inbox', uid },
    B = { folder: 'inbox', uid: uid - 1 }
  assert.ok(provider.apply(account, { ...B, kind: 'deleted', operation: 'peer' }, '1'))
  c.inbox.connect(id)
  await c.wait(id, 'completed')
  const first = (await c.list(id)).items[0]
  const version = (m) => ({ accountId: id, id: m.id, revision: m.revision })
  const snapshot = () => provider.snapshot(account)
  const commands = () => snapshot().commands.slice(1)
  const ensureB = () => {
    assert.equal(snapshot().find(B).deleted, 'peer')
    assert.ok(commands().every((cmd) => /^UID (MOVE|COPY|STORE|EXPUNGE) \d+( |$)/.test(cmd)))
    assert.ok(commands().every((cmd) => cmd.split(' ')[2] !== String(B.uid) || cmd.endsWith(' inbox')))
  }
  const request = {
    action: 'trash',
    items: [version(first)],
    approvalId: randomUUID(),
    intentId: randomUUID()
  }
  const act = async (input = request) => {
    const result = await c.inbox.dispatch({ kind: 'messages:change', input: changeInput.parse(input) })
    return flagOutput.parse(result.value)[0].result
  }
  const target = async () => (await c.list(id, { folderId: 'trash' })).items
  const refresh = async () => {
    await c.run(id, 'refresh')
    await c.wait(id, 'completed')
  }
  const restore = (m) => act({ items: [version(m)], intentId: randomUUID(), action: 'restore' })
  return {
    ...c,
    A,
    B,
    id,
    uid,
    account,
    provider,
    first,
    snapshot,
    commands,
    ensureB,
    request,
    act,
    refresh,
    target,
    restore
  }
}
test('1.5e 精确回收 A，B 保持另一端的待删标记，空能力与复制失败不变更原信', async (t) => {
  for (const [features, fault, expected] of [
    [['MOVE', 'UIDPLUS'], undefined, ['UID MOVE 9 trash']],
    [
      ['UIDPLUS'],
      undefined,
      ['UID COPY 7 trash', 'UID STORE 7 +FLAGS.SILENT (\\Deleted)', 'UID EXPUNGE 7']
    ],
    [[], undefined, []],
    [['UIDPLUS'], 'copyRejected', []]
  ]) {
    const c = await setup(t, features, fault)
    const result = await c.act()
    assert.equal(result.ok, !!expected.length)
    if (!features.length) assert.equal(result.error.code, 'UNSUPPORTED')
    if (result.ok) await c.wait(c.id, 'completed')
    assert.deepEqual(c.commands(), expected)
    t.diagnostic(
      (fault || features.join('+') || '无安全能力') + ' · ' + (expected.join(' → ') || '零写入')
    )
    c.ensureB()
    assert.equal(!!c.snapshot().find(c.A), !result.ok)
    if (result.ok) {
      assert.equal((await c.target())[0].id, c.first.id)
      assert.ok((await c.act()).ok)
      await c.wait(c.id, 'completed')
      assert.deepEqual(c.commands(), expected)
    } else {
      assert.equal((await c.target()).length, 0)
      const archived = await c.act({
        items: c.request.items,
        action: 'archiveLocal',
        intentId: randomUUID()
      })
      assert.ok(archived.ok)
      await c.wait(c.id, 'completed')
      assert.equal((await c.list(c.id, { archived: true })).items[0].id, c.first.id)
      assert.deepEqual(c.commands(), [])
    }
  }
})
test('1.5e 复制、标记或 MOVE 后掉线重查两端，不重放，副本证据无效绝不清除', async (t) => {
  for (const fault of ['afterCopy', 'afterMark', 'afterMove', 'beforeProof']) {
    const c = await setup(t, [fault === 'afterMove' ? 'MOVE' : 'UIDPLUS'], fault)
    assert.equal((await c.act()).error.code, 'NEEDS_REVIEW')
    if (fault !== 'afterMove') assert.ok(c.snapshot().find(c.A))
    const before = c.commands()
    assert.equal((await c.act()).ok, false)
    assert.deepEqual(c.commands(), before)
    await c.refresh()
    await c.refresh()
    c.ensureB()
    assert.equal(c.commands().filter((s) => /^UID (COPY|MOVE)/.test(s)).length, 1)
    if (fault === 'beforeProof') {
      assert.equal(c.commands().length, 1)
      assert.ok(c.snapshot().find(c.A))
    } else {
      assert.equal(c.snapshot().find(c.A), undefined)
      assert.equal((await c.target())[0].id, c.first.id)
      assert.equal(
        c.commands().filter((s) => s.startsWith('UID EXPUNGE')).length,
        Number(fault !== 'afterMove')
      )
    }
    t.diagnostic(fault + ' · ' + c.commands().join(' → '))
  }
})
test('1.5d 二次确认拒绝默认操作、错信、串账号、过期和重放，原路径还原身份不变', async (t) => {
  const guard = trashApproval()
  const c = await setup(t, ['UIDPLUS'])
  const { items, intentId } = c.request
  const request = { purpose: 'trash', items, intentId }
  assert.equal(await guard.confirm(request, async () => false), undefined)
  assert.equal(guard.consume(c.request), false)
  for (const patch of [{ accountId: 'gmail' }, { revision: 34 }, { id: 'other' }]) {
    const approvalId = await guard.confirm(request, async () => true)
    assert.equal(guard.consume({ ...c.request, items: [{ ...items[0], ...patch }], approvalId }), false)
  }
  const approvalId = await guard.confirm(request, async (count) => count === 1)
  const accepted = { ...c.request, approvalId }
  assert.equal(guard.consume(accepted), true)
  assert.equal(guard.consume(accepted), false)
  assert.ok((await c.act(accepted)).ok)
  await c.wait(c.id, 'completed')
  const [moved] = await c.target()
  assert.ok((await c.restore(moved)).ok)
  await c.wait(c.id, 'completed')
  assert.equal((await c.target()).length, 0)
  assert.equal((await c.list(c.id)).items[0].id, c.first.id)
  c.ensureB()
  let now = 10
  t.mock.method(Date, 'now', () => now)
  const expired = await guard.confirm(request, async () => true)
  now = 30011
  assert.equal(guard.consume({ ...c.request, approvalId: expired }), false)
})
test('1.4e 离线回收，另一端先完成、改目标、改变标记或能力失效时不覆盖', async (t) => {
  for (const race of ['same', 'other', 'mark', 'capability', 'generation']) {
    const c = await setup(t, ['UIDPLUS'])
    c.inbox.setConnectivity('offline')
    assert.ok((await c.act()).ok)
    assert.deepEqual(c.commands(), [])
    if (race === 'mark')
      c.provider.apply(c.account, { ...c.A, kind: 'mark', flag: 'starred', value: true }, '1')
    else if (race === 'capability') c.db.exec('DELETE FROM account_capabilities')
    else if (race === 'generation')
      c.db.exec("UPDATE pending_operations SET target_json=json_set(target_json,'$.generation','2')")
    else
      c.provider.apply(
        c.account,
        { ...c.A, kind: 'relocate', to: { folder: race === 'same' ? 'trash' : '项目资料', uid: 41 } },
        '1'
      )
    c.inbox.setConnectivity('online')
    await c.wait(c.id, 'completed')
    const status = (await c.inbox.dispatch({ kind: 'sync:status', input: { accountId: c.id } })).value[0]
    if (race === 'same') {
      assert.equal(status.state, 'completed')
      assert.equal((await c.target())[0].id, c.first.id)
    } else {
      assert.equal(status.state, 'moveReview')
      assert.match(status.covered.join(), /移动冲突/)
    }
    c.ensureB()
    assert.deepEqual(c.commands(), [])
  }
})
