import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer as smtpServer } from 'node:net'
import { createServer as graphServer } from 'node:http'
import { once } from 'node:events'
import { smtpOnce, graphOnce, sender, recipient } from '../src/worker/mail/probe.ts'

async function listen(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return server.address().port
}

for (const fault of [false, true]) {
  test('SMTP ' + (fault ? 'DATA 已接受但终答丢失' : '250 正常接受'), async (t) => {
    const inbox = []
    let calls = 0
    let submissions = 0
    let now = Date.UTC(2026, 3, 12)
    const server = smtpServer((socket) => {
      calls++
      let buffer = ''
      let data = false
      let body = ''
      socket.setEncoding('utf8')
      socket.on('error', () => socket.destroy())
      socket.write('220 relay.example.test ready\r\n')
      socket.on('data', (chunk) => {
        buffer += chunk
        while (buffer.includes('\r\n')) {
          const line = buffer.slice(0, buffer.indexOf('\r\n'))
          buffer = buffer.slice(line.length + 2)
          if (data) {
            if (line !== '.') {
              body += line + '\n'
              continue
            }
            data = false
            inbox.push({ body, at: now })
            if (fault) return socket.destroy()
            socket.write('250 accepted\r\n')
          } else if (line.startsWith('EHLO ')) socket.write('250 relay.example.test\r\n')
          else if (line === 'MAIL FROM:<' + sender + '>') socket.write('250 ok\r\n')
          else if (line === 'RCPT TO:<' + recipient + '>') socket.write('250 ok\r\n')
          else if (line === 'DATA') {
            submissions++
            data = true
            socket.write('354 continue\r\n')
          } else if (line === 'QUIT') socket.end('221 bye\r\n')
          else socket.end('500 unexpected command\r\n')
        }
      })
    })
    const port = await listen(t, server)
    const start = now
    const state = await smtpOnce(port, now)
    now += 60000
    assert.equal(state, fault ? 'unknown' : 'accepted')
    assert.equal(calls, 1)
    assert.equal(submissions, 1)
    assert.equal(inbox.length, 1)
    assert.equal(inbox[0].at, start)
    assert.ok(inbox[0].body.includes('<probe-' + start + '@example.test>'))
    t.diagnostic(
      'connections=' + calls + ' DATA=' + submissions + ' accepted=' + inbox.length + ' state=' + state
    )
  })
  test('Graph ' + (fault ? '接受后返回 504' : '202 正常接受'), async (t) => {
    let requests = 0
    const inbox = []
    const server = graphServer(async (req, res) => {
      requests++
      if (req.method !== 'POST' || req.url !== '/v1.0/me/sendMail') {
        res.writeHead(400).end()
        return
      }
      let payload = ''
      for await (const chunk of req) payload += chunk
      inbox.push(JSON.parse(payload))
      res.writeHead(fault ? 504 : 202, { 'Retry-After': '0' }).end()
    })
    const port = await listen(t, server)
    const state = await graphOnce(port)
    assert.equal(state, fault ? 'unknown' : 'accepted')
    assert.equal(requests, 1)
    assert.equal(inbox.length, 1)
    assert.deepEqual(inbox[0].message.toRecipients, [{ emailAddress: { address: recipient } }])
    t.diagnostic('POST=' + requests + ' accepted=' + inbox.length + ' state=' + state)
  })
}
