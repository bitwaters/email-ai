import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mailbox } from './inbox-store.mjs'
import { mailStore, openCore } from './mail-store.mjs'
import { simulatedProvider } from '../src/worker/mail/device.ts'
import { inboxService } from '../src/worker/mail/inbox.ts'
import { setImmediate } from 'node:timers/promises'

async function fixture(t) {
  const server = mailStore(t)
  const provider = simulatedProvider(server.db)
  const c = mailbox(t, { provider })
  c.inbox.connect()
  await Promise.all(['gmail', '163'].map((a) => c.wait(a, 'completed')))
  const account = (id) => c.db.prepare('SELECT * FROM accounts WHERE id=?').get(id)
  const events = (id) =>
    server.db.prepare('SELECT count(*) FROM simulation_events WHERE account_id=?').pluck().get(id)
  const status = async (accountId) =>
    (await c.inbox.dispatch({ kind: 'sync:status', input: { accountId } })).value[0]
  const change = async (m, action, intentId = randomUUID()) => {
    const { id, accountId, revision } = m
    const r = await c.inbox.dispatch({
      kind: 'messages:change',
      input: { action, intentId, items: [{ accountId, id, revision }] }
    })
    return r.value[0].result
  }
  return { ...c, account, events, change, provider, status }
}
test('离线意图落盘，重启先核对服务端，已完成不重放，其他账号可继续', async (t) => {
  const { db, vault, inbox, account, events, provider, list, change, status, run } = await fixture(t)
  const a = (await list('gmail')).items[0],
    b = (await list('163')).items[0]
  await run('gmail', 'pause')
  const intent = randomUUID()
  assert.ok((await change(a, 'seen', intent)).ok)
  assert.ok((await change(a, 'seen', intent)).ok)
  assert.equal((await change(a, 'star', intent)).error.code, 'CONFLICT')
  assert.equal((await list('gmail')).items[0].unread, false)
  assert.match((await status('gmail')).covered.join(), /等待同步/)
  assert.equal(events('gmail'), 0)
  assert.ok((await change(b, 'star')).ok)
  assert.equal(events('163'), 1)
  const remote = account('gmail')
  assert.ok(
    provider.apply(remote, { kind: 'mark', folder: 'inbox', uid: 9, flag: 'seen', value: true }, '1')
  )
  inbox.close()
  db.close()
  const recovered = openCore({ ...vault, fresh: false })
  const client = inboxService(recovered, () => {}, { provider })
  try {
    client.connect('gmail')
    for (let i = 0; i < 200 && client.status('gmail').state !== 'completed'; i++) await setImmediate()
    assert.equal(client.status('gmail').state, 'completed')
    assert.deepEqual(
      recovered.prepare("SELECT state,attempts FROM pending_operations WHERE account_id='gmail'").all(),
      [{ state: 'done', attempts: 0 }]
    )
    assert.equal(events('gmail'), 1)
  } finally {
    client.close()
    recovered.close()
  }
})
test('移动后保留身份、不追写旧位置，另一账号的独立标记可合并', async (t) => {
  const { inbox, wait, events, account, provider, list, change, status } = await fixture(t)
  const a = (await list('gmail')).items[0],
    b = (await list('163')).items[0]
  inbox.setConnectivity('offline')
  assert.ok((await change(a, 'star')).ok)
  assert.ok((await change(b, 'seen')).ok)
  assert.ok(
    provider.apply(
      account('gmail'),
      { kind: 'relocate', folder: 'inbox', uid: 9, to: { folder: 'trash', uid: 11 } },
      '1'
    )
  )
  assert.ok(
    provider.apply(
      account('163'),
      { kind: 'mark', folder: 'inbox', uid: 7, flag: 'starred', value: true },
      '1'
    )
  )
  inbox.setConnectivity('online')
  await Promise.all(['gmail', '163'].map((id) => wait(id, 'completed')))
  const moved = (await list('gmail', { folderId: 'trash' })).items[0]
  assert.equal(moved.id, a.id)
  assert.equal(moved.flagged, false)
  assert.equal(events('gmail'), 1)
  const conflict = await status('gmail')
  assert.equal(conflict.state, 'conflict')
  assert.match(conflict.covered.join(), /冲突.*R4/)
  const merged = (await list('163')).items[0]
  assert.ok(merged.flagged && !merged.unread)
  assert.equal(events('163'), 2)
})
test('反复切换必须保留更新的远端决定，本机撤回只比较最后意图，冲突不随刷新重试', async (t) => {
  const { inbox, wait, events, account, provider, list, change, status, run } = await fixture(t)
  const a = (await list('gmail')).items[0],
    b = (await list('163')).items[0]
  inbox.setConnectivity('offline')
  assert.ok((await change(a, 'seen')).ok)
  assert.ok((await change(b, 'star')).ok)
  assert.ok((await change((await list('163')).items[0], 'unstar')).ok)
  const remote = account('gmail')
  const mark = { kind: 'mark', folder: 'inbox', uid: 9, flag: 'seen' }
  assert.ok(provider.apply(remote, { ...mark, value: true }, '1'))
  assert.ok(provider.apply(remote, { ...mark, value: false }, '2'))
  inbox.setConnectivity('online')
  await Promise.all(['gmail', '163'].map((id) => wait(id, 'completed')))
  await run('gmail', 'refresh')
  await wait('gmail', 'completed')
  assert.equal((await status('gmail')).state, 'conflict')
  assert.equal((await list('gmail')).items[0].unread, true)
  assert.equal(events('gmail'), 2)
  assert.equal(events('163'), 0)
  assert.ok((await change((await list('gmail')).items[0], 'seen')).ok)
  assert.equal((await status('gmail')).state, 'completed')
  assert.equal(events('gmail'), 3)
})
