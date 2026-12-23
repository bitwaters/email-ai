import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localMailbox } from './local-mailbox.mjs'
import { verifyConnection } from '../src/worker/mail/connection.ts'

test('测试邮箱仅做 TLS 登录、只读获取 UID 和 SMTP 验证，拒绝失效授权', async (t) => {
  const { fixture, mode, commands } = await localMailbox(t)
  for (const provider of ['gmail', '163']) {
    mode.provider = provider
    const identity = {
      provider,
      address: 'relay@example.test',
      ...(provider === 'gmail' ? { accessToken: 'test-token' } : { authorizationCode: 'test-code' })
    }
    for (const rejected of [null, 'imap', 'smtp', null]) {
      mode.rejected = rejected
      commands.length = 0
      const result = await verifyConnection(identity, fixture)
      assert.deepEqual(
        result,
        rejected ? { ok: false, channel: rejected } : { ok: true },
        commands.join(' ')
      )
      assert.ok(commands.includes(provider === 'gmail' ? 'AUTHENTICATE' : 'ID'))
      assert.ok(
        !commands.some((c) => ['SELECT', 'STORE', 'SMTP MAIL', 'SMTP RCPT', 'SMTP DATA'].includes(c))
      )
      if (rejected !== 'imap') {
        assert.ok(commands.includes('EXAMINE'))
        assert.ok(commands.includes('SMTP AUTH'))
      }
    }
  }
})

test('不信任的 TLS 证书在传递授权信息前失败，连接测试不投递', async (t) => {
  const { fixture, mode, commands, accepted } = await localMailbox(t)
  const untrusted = { ...fixture, ca: Buffer.alloc(0) }
  for (const provider of ['gmail', '163']) {
    mode.provider = provider
    const identity = {
      provider,
      address: 'relay@example.test',
      ...(provider === 'gmail' ? { accessToken: 'test-token' } : { authorizationCode: 'test-code' })
    }
    assert.deepEqual(await verifyConnection(identity, untrusted), { ok: false, channel: 'imap' })
    assert.deepEqual(commands, [])
    assert.deepEqual(accepted, [])
  }
})
