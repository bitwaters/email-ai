import assert from 'node:assert/strict'
import { createServer } from 'node:tls'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
export async function localMailbox(t) {
  const dir = await mkdtemp(join(tmpdir(), 'relay-tls-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-out',
      'cert.pem',
      '-keyout',
      'key.pem'
    ],
    { cwd: dir, stdio: 'ignore' }
  )
  const cert = await readFile(join(dir, 'cert.pem'))
  const key = await readFile(join(dir, 'key.pem'))
  const mode = { provider: 'gmail', rejected: null, loseReply: false, receipt: 'received' }
  const accepted = []
  const commands = []
  async function start(protocol) {
    const server = createServer({ key, cert }, (socket) => {
      let body = null
      const { provider, rejected } = mode
      const say = (text) => socket.write(text + '\r\n')
      socket.on('error', () => socket.destroy())
      say(protocol === 'imap' ? '* OK IMAP ready' : '220 smtp.example.test')
      let buffer = ''
      socket.setEncoding('utf8')
      socket.on('data', (chunk) => {
        buffer += chunk
        while (buffer.includes('\r\n')) {
          const line = buffer.slice(0, buffer.indexOf('\r\n'))
          buffer = buffer.slice(line.length + 2)
          const [tag, cmd, method] = line.split(' ')
          if (protocol === 'smtp') {
            if (body !== null) {
              if (line !== '.') {
                body += line + '\n'
                continue
              }
              const id = body.match(/^Message-ID: (<[a-f0-9]{32}@example\.test>)$/im)?.[1]
              assert.ok(id)
              accepted.push(id)
              body = null
              if (mode.loseReply) return socket.destroy()
              say('250 accepted')
              continue
            }
            commands.push('SMTP ' + tag)
            if (tag === 'EHLO')
              say('250-smtp.example.test\r\n250 AUTH ' + (provider === 'gmail' ? 'XOAUTH2' : 'PLAIN'))
            else if (tag === 'AUTH') {
              assert.equal(cmd, provider === 'gmail' ? 'XOAUTH2' : 'PLAIN')
              say(rejected === 'smtp' ? '535 denied' : '235 authenticated')
            } else if (
              line === 'MAIL FROM:<relay@example.test>' ||
              line === 'RCPT TO:<relay@example.test>'
            )
              say('250 OK')
            else if (tag === 'DATA') {
              body = ''
              say('354 continue')
            } else if (tag === 'QUIT') socket.end('221 bye\r\n')
            else socket.end('500 denied\r\n')
            continue
          }
          commands.push(cmd)
          if (cmd === 'CAPABILITY')
            say(
              '* CAPABILITY IMAP4rev1 NAMESPACE ' +
                (provider === 'gmail' ? 'AUTH=XOAUTH2 SASL-IR' : 'ID')
            )
          else if (cmd === 'ID') say('* ID ("name" "test" "version" "1")')
          else if (cmd === 'AUTHENTICATE' || cmd === 'LOGIN') {
            if (rejected === 'imap') {
              say(tag + ' NO [AUTHENTICATIONFAILED] refused')
              continue
            }
            if (cmd === 'AUTHENTICATE') assert.equal(method, 'XOAUTH2')
          } else if (cmd === 'NAMESPACE') say('* NAMESPACE (("" "/")) NIL NIL')
          else if (cmd === 'LIST') say('* LIST (\\HasNoChildren) "/" "INBOX"')
          else if (cmd === 'EXAMINE') {
            say('* 1 EXISTS\r\n* OK [UIDVALIDITY 1] stable')
            say(tag + ' OK [READ-ONLY] complete')
            continue
          } else if (cmd === 'UID' && method === 'SEARCH') {
            assert.ok(line.toLowerCase().includes('message-id'))
            assert.ok(line.includes(accepted.at(-1)))
            say(
              mode.receipt === 'absent'
                ? '* SEARCH'
                : mode.receipt === 'multiple'
                  ? '* SEARCH 7 8'
                  : '* SEARCH 7'
            )
          } else if (cmd === 'UID' && method === 'FETCH' && line.includes('ENVELOPE')) {
            const id = mode.receipt === 'mismatch' ? '<other@example.test>' : accepted.at(-1)
            say('* 1 FETCH (UID 7 ENVELOPE (NIL NIL NIL NIL NIL NIL NIL NIL NIL "' + id + '"))')
          } else if (cmd === 'FETCH' || cmd === 'UID') say('* 1 FETCH (UID 7)')
          else if (cmd === 'LOGOUT') say('* BYE')
          else {
            say(tag + ' BAD unexpected')
            continue
          }
          say(tag + ' OK complete')
        }
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    return server.address().port
  }
  const fixture = { imapPort: await start('imap'), smtpPort: await start('smtp'), ca: cert }
  return { fixture, mode, commands, accepted }
}
