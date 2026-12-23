import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { googleDesktop } from '../src/main/google-oauth.mts'

test('Gmail 回环回调拒绝错误和重复 state，验证 PKCE、刷新与撤销', async (t) => {
  const browserFetch = globalThis.fetch
  const calls = []
  let challenge, redirect
  const client = googleDesktop('local-test-client')
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const params = new URLSearchParams(opts.body)
    const kind = params.get('grant_type') || 'revoke'
    calls.push(kind)
    assert.equal(opts.method, 'POST')
    if (kind === 'revoke') {
      assert.equal(url, 'https://oauth2.googleapis.com/revoke')
      assert.equal(params.get('token'), 'test-refresh')
      return new Response(null, { status: 200 })
    }
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    if (kind === 'authorization_code') {
      assert.equal(params.get('code'), 'test-code')
      assert.equal(params.get('redirect_uri'), redirect)
      assert.equal(
        createHash('sha256').update(params.get('code_verifier')).digest('base64url'),
        challenge
      )
    } else {
      if (calls.includes('revoke')) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      assert.equal(params.get('refresh_token'), 'test-refresh')
    }
    return Response.json({
      access_token: 'test-access',
      refresh_token: 'test-refresh',
      token_type: 'Bearer',
      expires_in: 3600
    })
  })
  const result = await client.authorize(async (url) => {
    const auth = new URL(url)
    assert.equal(auth.origin, 'https://accounts.google.com')
    const fields = auth.searchParams
    assert.equal(fields.get('code_challenge_method'), 'S256')
    assert.ok(!fields.has('code_verifier'))
    challenge = fields.get('code_challenge')
    redirect = fields.get('redirect_uri')
    assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/oauth2\/callback$/)
    const state = fields.get('state')
    const callback = (extra) => browserFetch(redirect + '?code=test-code&state=' + extra)
    assert.equal((await callback('invalid')).status, 400)
    assert.equal((await callback(state + '&state=' + state)).status, 400)
    assert.equal(calls.length, 0)
    const ok = await callback(state)
    assert.equal(ok.status, 200)
    assert.ok(!(await ok.text()).includes('test-code'))
    assert.equal((await callback(state)).status, 400)
  })
  assert.equal(result.access_token, 'test-access')
  assert.equal((await client.refresh(result.refresh_token)).access_token, 'test-access')
  await client.revoke(result.refresh_token)
  await assert.rejects(client.refresh(result.refresh_token), /^Error: AUTH$/)
  assert.deepEqual(calls, ['authorization_code', 'refresh_token', 'revoke', 'refresh_token'])
})

test('拒绝授权或回调参数不唯一时不交换令牌，回环端口及时关闭', async (t) => {
  const request = globalThis.fetch
  const exchange = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected token exchange')
  })
  const client = googleDesktop('local-test-client')
  const states = new Set()
  for (const params of ['error=access_denied', 'code=first&code=second']) {
    let callback
    await assert.rejects(
      client.authorize(async (url) => {
        const fields = new URL(url).searchParams
        const state = fields.get('state')
        states.add(state)
        callback = fields.get('redirect_uri') + '?' + params + '&state=' + state
        await request(callback)
      }),
      /^Error: AUTH$/
    )
    await assert.rejects(request(callback, { signal: AbortSignal.timeout(1500) }))
    assert.equal(exchange.mock.callCount(), 0)
  }
  assert.equal(states.size, 2)
})
