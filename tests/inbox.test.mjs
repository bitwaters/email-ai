import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailbox } from './inbox-store.mjs'
test('1.1c 近 30 天优先、两账号并行、历史缺口按日期重试、离线仍可读', async (t) => {
  const gate = Promise.withResolvers()
  const { inbox, wait, list, run, db } = mailbox(t, {
    gap: true,
    afterRecent: (id) => (id === 'gmail' ? gate.promise : Promise.resolve())
  })
  inbox.connect()
  const progress = await wait('gmail', 'backfill')
  assert.match(progress.covered.join(), /近 30 天.*尚未下载 2 封/)
  await wait('163', 'completed')
  assert.equal((await list('163')).items.length, 7)
  const recent = await list('gmail')
  assert.equal(recent.items.length, 7)
  assert.ok(recent.incomplete)
  assert.ok(recent.items.every((m) => m.time > Date.now() - 30 * 86400000))
  assert.match(recent.items[0].subject, /R4/)
  assert.equal(recent.items[0].attachmentCount, 1)
  gate.resolve()
  const gap = await wait('gmail', 'partial')
  assert.equal(gap.failed, 1)
  assert.match(gap.covered.join(), /\d+\/\d+.*下载失败/)
  assert.equal((await list('gmail')).items.length, 8)
  await run('gmail', 'retry')
  await wait('gmail', 'completed')
  const all = await list('gmail')
  assert.equal(all.incomplete, false)
  assert.equal(all.items.length, 9)
  const page = await list('gmail', { limit: 4 })
  assert.deepEqual((await list('gmail', { cursor: page.next })).items, all.items.slice(4))
  assert.equal((await list('gmail', { unread: true })).items.length, 3)
  assert.equal((await list('gmail', { starred: true })).items.length, 1)
  assert.equal((await list('gmail', { folderId: 'sent' })).items.length, 1)
  assert.equal(db.prepare('SELECT count(*) FROM sync_failures').pluck().get(), 0)
  await run('gmail', 'pause')
  inbox.setConnectivity('offline')
  await wait('163', 'offline')
  assert.equal((await list('163')).items.length, 7)
  inbox.setConnectivity('online')
  await wait('163', 'completed')
  assert.equal(inbox.status('gmail').state, 'paused')
  await run('gmail', 'resume')
  await wait('gmail', 'completed')
})
test('1.1c 过期授权停止本账号，其余正常，拒绝未知账号', async (t) => {
  const { inbox, wait, changes } = mailbox(t, { expired: 'gmail' })
  inbox.connect()
  const expired = await wait('gmail', 'auth')
  assert.match(expired.covered.join(), /授权已过期/)
  await wait('163', 'completed')
  assert.deepEqual(
    changes.filter(([id]) => id === 'gmail').map(([, state]) => state),
    ['running', 'auth']
  )
  assert.equal(
    (await inbox.dispatch({ kind: 'sync:run', input: { accountId: 'other', mode: 'retry' } })).error
      .code,
    'POLICY'
  )
})

test('1.1b 已取得近期邮件后收到新信，下一页先交付新信再继续早期邮件', async (t) => {
  const { simulatedProvider } = await import('../src/worker/mail/device.ts')
  const { sampleMail } = await import('../src/worker/mail/sample-mail.ts')
  const { mailStore } = await import('./mail-store.mjs')
  const server = mailStore(t)
  let arriving = false
  const provider = simulatedProvider(server.db, (account) => {
    const data = sampleMail(account)
    if (arriving) {
      const inbox = data.get('inbox')
      const mail = {
        ...inbox[2].mail,
        subject: '即时复核',
        gmailId: '900099',
        messageIds: ['<new@example.test>'],
        receivedAt: Date.now()
      }
      inbox.push({ uid: 99, files: {}, mail })
    }
    return data
  })
  const samples = []
  const client = mailbox(t, {
    provider,
    afterRecent: async () => {
      const rows = (await client.list('gmail')).items
      samples.push([rows.length, rows[0].subject])
      arriving = true
    }
  })
  client.inbox.connect('gmail')
  await client.wait('gmail', 'completed')
  assert.deepEqual(samples, [
    [7, 'B2 地下室图纸复核 · R4'],
    [8, '即时复核']
  ])
  assert.equal((await client.list('gmail')).items.length, 10)
})
