import { createServer as httpServer } from 'node:http'
import { connect, createServer, type Socket, type Server } from 'node:net'
import { createServer as createTLS, createSecureContext, TLSSocket } from 'node:tls'
import { once } from 'node:events'
import { generate } from 'selfsigned'

// The only destinations for setup are short-lived, loopback-only test peers.
// Their private key is generated in memory. Setup never accepts mail. Only an explicit in-process test sink can receive DATA.
const certificate = () =>
  generate([{ name: 'commonName', value: 'localhost' }], {
    algorithm: 'sha256',
    extensions: [
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' }
        ]
      }
    ]
  })
let pending: ReturnType<typeof certificate> | undefined
export type Sink = {
  envelopes: string[][]
  messages: Buffer[]
  reject?: string[]
  temporary?: boolean
  loseFinal?: boolean
}
type Mode = {
  sink?: Sink
  proxy?: 'system' | 'custom' | 'direct' | 'broken'
  provider: 'gmail' | '163'
  rejected?: 'imap' | 'smtp'
  starttls?: { imap: boolean; smtp: boolean }
}
export async function simulate(mode: Mode) {
  const { private: key, cert } = await (pending ??= certificate())
  const servers: Server[] = []
  const sockets = new Set<Socket>()
  const commands: string[] = []
  const gmail = mode.provider === 'gmail'
  function close() {
    for (const s of sockets) s.destroy()
    for (const s of servers) s.close()
  }
  async function start(protocol: 'imap' | 'smtp') {
    const mail = protocol === 'imap'
    function session(socket: Socket, secure: boolean, greet = true) {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      socket.setTimeout(12000, () => socket.destroy())
      socket.on('error', () => socket.destroy())
      const say = (text: string) => socket.write(text + '\r\n')
      if (greet) say(mail ? '* OK IMAP ready' : '220 smtp.example.test')
      let buffer = ''
      const sink = mode.sink
      let authorized = false,
        data: string[] | undefined
      let envelope: string[] | undefined
      function receive(chunk: Buffer) {
        buffer += chunk.toString()
        if (buffer.length > (sink ? 1048576 : 8192)) return socket.destroy()
        while (buffer.includes('\r\n')) {
          const line = buffer.slice(0, buffer.indexOf('\r\n'))
          buffer = buffer.slice(line.length + 2)
          if (data && sink) {
            if (line !== '.') {
              data.push(line.replace(/^\.\./, '.'))
              continue
            }
            sink.messages.push(Buffer.from(data.join('\r\n') + '\r\n'))
            data = undefined
            envelope = undefined
            if (sink.loseFinal) return socket.destroy()
            say('250 2.0.0 accepted')
            continue
          }
          const [tag, cmd, method] = line.split(' ')
          if (!tag) return socket.destroy()
          commands.push(mail ? cmd || '' : 'SMTP ' + tag)
          if (!secure && (mail ? cmd : tag) === 'STARTTLS') {
            socket.off('data', receive)
            say(mail ? tag + ' OK begin TLS' : '220 begin TLS')
            const tls = new TLSSocket(socket, {
              isServer: true,
              secureContext: createSecureContext({ key, cert })
            })
            session(tls, true, false)
            return
          }
          if (!mail) {
            if (secure && authorized && sink && tag === 'MAIL') {
              envelope = []
              sink.envelopes.push(envelope)
              say('250 ok')
            } else if (secure && authorized && sink && envelope && tag === 'RCPT') {
              const target = /^RCPT TO:<([^<>]+)>/.exec(line)?.[1]
              if (!target) return socket.destroy()
              envelope.push(target)
              say(
                sink.reject?.includes(target)
                  ? sink.temporary
                    ? '451 deferred'
                    : '550 refused'
                  : '250 ok'
              )
            } else if (secure && authorized && sink && envelope?.length && tag === 'DATA') {
              data = []
              say('354 continue')
            } else if (tag === 'EHLO')
              say(
                '250-smtp.example.test\r\n250 ' +
                  (!secure ? 'STARTTLS' : gmail ? 'AUTH XOAUTH2' : 'AUTH PLAIN')
              )
            else if (tag === 'AUTH' && secure) {
              authorized = mode.rejected !== 'smtp' && cmd === (gmail ? 'XOAUTH2' : 'PLAIN')
              say(
                mode.rejected === 'smtp' || cmd !== (gmail ? 'XOAUTH2' : 'PLAIN')
                  ? '535 denied'
                  : '235 authenticated'
              )
            } else socket.end(tag === 'QUIT' ? '221 bye\r\n' : '500 denied\r\n')
            continue
          }
          if (cmd === 'CAPABILITY')
            say(
              '* CAPABILITY IMAP4rev1 NAMESPACE ' +
                (!secure
                  ? 'STARTTLS LOGINDISABLED'
                  : gmail
                    ? 'AUTH=XOAUTH2 SASL-IR SPECIAL-USE X-GM-EXT-1 MOVE IDLE UIDPLUS'
                    : 'ID SPECIAL-USE UIDPLUS')
            )
          else if (!secure) return socket.destroy()
          else if (cmd === 'ID') say('* ID ("name" "test" "version" "1")')
          else if (cmd === 'LOGIN' || cmd === 'AUTHENTICATE') {
            if (mode.rejected === 'imap' || (gmail ? method !== 'XOAUTH2' : cmd !== 'LOGIN')) {
              say(tag + ' NO [AUTHENTICATIONFAILED] refused')
              continue
            }
          } else if (cmd === 'NAMESPACE') say('* NAMESPACE (("" "/")) NIL NIL')
          else if (cmd === 'LSUB') {
            say(tag + ' OK complete')
            continue
          } else if (cmd === 'LIST') {
            say('* LIST (\\HasNoChildren) "/" "INBOX"')
            if (line.includes('*') || line.includes('%')) {
              const paths = gmail
                ? ['[Gmail]/Sent Mail', '[Gmail]/Drafts', '[Gmail]/Trash', '[Gmail]/Spam']
                : ['&XfJT0ZAB-', '&g0l6P3ux-', '&XfJSIJZk-', '&V4NXPpCuTvY-']
              for (const [n, role] of ['Sent', 'Drafts', 'Trash', 'Junk'].entries())
                say('* LIST (\\HasNoChildren \\' + role + ') "/" "' + paths[n] + '"')
              say('* LIST (\\HasNoChildren) "/" "&mHl27o1EZZk-"')
            }
          } else if (cmd === 'EXAMINE') {
            say('* 1 EXISTS\r\n* OK [UIDVALIDITY 1] stable')
            say(tag + ' OK [READ-ONLY] complete')
            continue
          } else if (cmd === 'FETCH' || cmd === 'UID') say('* 1 FETCH (UID 7)')
          else if (cmd === 'LOGOUT') say('* BYE')
          else {
            say(tag + ' BAD unexpected')
            continue
          }
          say(tag + ' OK complete')
        }
      }
      socket.on('data', receive)
    }
    const server = mode.starttls?.[protocol]
      ? createServer((socket) => session(socket, false))
      : createTLS({ key, cert }, (socket) => session(socket, true))
    servers.push(server)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('UNAVAILABLE')
    return address.port
  }
  try {
    const fixture = {
      imapPort: await start('imap'),
      smtpPort: await start('smtp'),
      ca: Buffer.from(cert),
      starttls: mode.starttls
    }
    // A CONNECT proxy can reach exactly the two volatile ports created above.
    if (!mode.proxy || mode.proxy === 'direct') return { fixture, commands, close }
    const tunnel = httpServer()
    servers.push(tunnel)
    tunnel.on('connect', (req, socket, head) => {
      const port = [fixture.imapPort, fixture.smtpPort].find((p) => req.url === '127.0.0.1:' + p)
      commands.push(
        'PROXY ' + (port === fixture.imapPort ? 'imap' : port === fixture.smtpPort ? 'smtp' : 'invalid')
      )
      socket.on('error', () => socket.destroy())
      if (!port || mode.proxy === 'broken')
        return socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      const upstream = connect(port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        socket.pipe(upstream).pipe(socket)
      })
      upstream.on('error', () => socket.destroy())
      socket.on('close', () => upstream.destroy())
      upstream.on('close', () => socket.destroy())
    })
    tunnel.listen(0, '127.0.0.1')
    await once(tunnel, 'listening')
    const address = tunnel.address()
    if (!address || typeof address === 'string') throw Error('UNAVAILABLE')
    return { fixture: { ...fixture, proxyPort: address.port }, commands, close }
  } catch (err) {
    close()
    throw err
  }
}
