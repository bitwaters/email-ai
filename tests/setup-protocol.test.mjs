import { test } from 'node:test'
import assert from 'node:assert/strict'
import { simulate } from '../src/worker/mail/simulator.ts'
import { inspectConnection } from '../src/worker/mail/connection.ts'
import { inputs } from '../src/shared/accounts.ts'

test('模拟接入的两种握手、独立失败、STARTTLS 和只读边界', async () => {
  for (const provider of ['gmail', '163']) {
    const identity = {
      provider,
      address: 'relay@example.test',
      accessToken: 'test-token',
      authorizationCode: 'test-code'
    }
    for (const rejected of [undefined, 'imap', 'smtp']) {
      const peer = await simulate({
        provider,
        rejected,
        starttls: { imap: !!rejected, smtp: !!rejected }
      })
      try {
        const result = await inspectConnection(identity, peer.fixture)
        assert.equal(result.receive === '通过', rejected !== 'imap', JSON.stringify(result))
        assert.equal(result.send === '通过', rejected !== 'smtp', JSON.stringify(result))
        const commands = peer.commands
        assert.ok(commands.includes(provider === 'gmail' ? 'AUTHENTICATE' : 'ID'))
        assert.ok(commands.includes('SMTP AUTH'))
        if (rejected) assert.ok(commands.includes('STARTTLS') && commands.includes('SMTP STARTTLS'))
        assert.ok(
          !commands.some((c) =>
            ['SMTP MAIL', 'SMTP RCPT', 'SMTP DATA', 'STORE', 'SELECT', 'APPEND'].includes(c)
          )
        )
      } finally {
        peer.close()
      }
    }
  }
  assert.equal(
    inputs['accounts:authorize'].safeParse({
      preset: 'gmail',
      address: 'me@example.test',
      password: 'n/a'
    }).success,
    false
  )
})

import { discoverFolders } from '../src/worker/mail/folders.ts'
test('目录只采纳唯一的服务端标记，不从中英文名称猜测目标', () => {
  const folder = (name, ...flags) => ({ listed: true, name, path: name, flags: new Set(flags) })
  const rows = discoverFolders([
    folder('INBOX'),
    folder('Trash'),
    folder('已删除'),
    folder('A', '\\Sent'),
    folder('B', '\\Sent'),
    folder('C', '\\Trash', '\\NoSelect'),
    folder('D', '\\Drafts', '\\Junk'),
    folder('E', '\\Archive')
  ])
  assert.deepEqual(
    rows.map((f) => f.purpose),
    ['inbox', undefined, undefined, undefined, undefined, undefined, undefined, 'archive']
  )
})

test('1.1d 模拟 IMAP、SMTP 代理路由及拒绝直连，保留中文目录与能力差异', async () => {
  for (const provider of ['gmail', '163'])
    for (const proxy of ['system', 'custom', 'broken']) {
      const peer = await simulate({ provider, proxy })
      try {
        const result = await inspectConnection(
          {
            provider,
            address: 'relay@example.test',
            accessToken: 'test-token',
            authorizationCode: 'test-code'
          },
          peer.fixture
        )
        const via = peer.commands.filter((cmd) => cmd.startsWith('PROXY')).sort()
        assert.deepEqual(via, ['PROXY imap', 'PROXY smtp'])
        if (proxy === 'broken') {
          assert.equal(peer.commands.length, 2)
          assert.notEqual(result.receive, '通过')
          assert.notEqual(result.send, '通过')
          continue
        }
        assert.equal(result.receive, '通过')
        assert.equal(result.send, '通过')
        assert.equal(result.features.includes('MOVE'), provider === 'gmail')
        assert.equal(
          result.folders.find((f) => f.purpose === 'sent').name,
          provider === 'gmail' ? 'Sent Mail' : '已发送'
        )
        assert.equal(result.folders.find((f) => f.name === '项目资料').purpose, undefined)
        assert.ok(!peer.commands.some((c) => /^SMTP (MAIL|RCPT|DATA)$/.test(c)))
      } finally {
        peer.close()
      }
    }
})
