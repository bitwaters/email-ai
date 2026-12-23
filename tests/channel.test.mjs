import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { launch } from './launch.mjs'
import { localMailbox } from './local-mailbox.mjs'

async function channelProbe(t) {
  const profile = await mkdtemp(join(tmpdir(), 'relay-delivery-'))
  const desktop = await launch(profile)
  t.after(async () => {
    await desktop.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  })
  await desktop.firstWindow({ timeout: 12000 })
  return (input) =>
    desktop.evaluate(
      ({ app, utilityProcess }, input) =>
        new Promise((resolve, reject) => {
          const child = utilityProcess.fork(app.getAppPath() + '/out/main/channel.js', [], {
            serviceName: 'Relay TLS test'
          })
          const timeout = setTimeout(() => {
            child.kill()
            reject(Error('probe timeout'))
          }, 20000)
          child.once('exit', () => {
            clearTimeout(timeout)
            reject(Error('probe exited'))
          })
          child.once('message', (data) => {
            clearTimeout(timeout)
            resolve(data)
            child.kill()
          })
          child.postMessage(input)
        }),
      input
    )
}

test('Electron 后台用 Gmail TLS 替身核对 SMTP 提交与独立 IMAP 实收', async (t) => {
  const { fixture, mode, commands, accepted } = await localMailbox(t)
  const probe = await channelProbe(t)
  for (const [loseReply, receipt, expected] of [
    [false, 'received', 'received'],
    [true, 'received', 'received'],
    [true, 'absent', 'absent'],
    [true, 'multiple', 'multiple'],
    [false, 'mismatch', 'unverified']
  ]) {
    mode.loseReply = loseReply
    mode.receipt = receipt
    commands.length = 0
    accepted.length = 0
    const marker = randomBytes(16).toString('hex')
    const result = await probe({ kind: 'gmail', ...fixture, ca: fixture.ca.toString(), marker })
    assert.equal(result.submission, loseReply ? 'unknown' : 'accepted')
    assert.equal(result.receipt, expected, commands.join(' '))
    assert.equal(commands.filter((c) => c === 'SMTP DATA').length, 1)
    assert.equal(commands.filter((c) => c === 'SMTP MAIL').length, 1)
    assert.equal(commands.filter((c) => c === 'SMTP RCPT').length, 1)
    assert.ok(commands.includes('EXAMINE'))
    assert.ok(commands.includes('SMTP AUTH'))
    assert.ok(commands.includes('AUTHENTICATE'))
    assert.deepEqual(accepted, ['<' + marker + '@example.test>'])
    t.diagnostic(
      'Node ' +
        result.runtime +
        ' DATA=1 accepted=1 status=' +
        result.submission +
        ' receipt=' +
        result.receipt
    )
  }
})

test('Electron 后台在 Graph 接受后 504 不重投', async (t) => {
  const probe = await channelProbe(t)
  let requests = 0,
    accepted = 0
  const server = createServer(async (req, res) => {
    requests++
    let body = ''
    for await (const chunk of req) body += chunk
    if (
      req.method === 'POST' &&
      req.url === '/v1.0/me/sendMail' &&
      JSON.parse(body).message.toRecipients[0].emailAddress.address === 'to@example.test'
    )
      accepted++
    res.writeHead(504, { 'Retry-After': '0' }).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const result = await probe({ kind: 'graph', port: server.address().port })
  assert.equal(result.submission, 'unknown')
  assert.equal(requests, 1)
  assert.equal(accepted, 1)
  t.diagnostic('Node ' + result.runtime + ' POST=1 accepted=1 status=unknown')
})
