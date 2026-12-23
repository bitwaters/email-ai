import { createTransport } from 'nodemailer'
import { simulate, type Sink } from '../mail/simulator.ts'
export type Result = 'accepted' | 'unknown' | 'failed'
export async function loopback(
  provider: 'gmail' | '163',
  from: string,
  to: string[],
  raw: Buffer,
  sink: Sink = { envelopes: [], messages: [] }
) {
  const peer = await simulate({ provider, sink })
  const smtp = createTransport({
    host: '127.0.0.1',
    port: peer.fixture.smtpPort,
    secure: true,
    pool: false,
    name: 'relay.example.test',
    tls: { ca: peer.fixture.ca, servername: 'localhost', rejectUnauthorized: true },
    auth:
      provider === 'gmail'
        ? { type: 'OAuth2', user: 'demo@example.test', accessToken: 'simulation' }
        : { user: 'demo@example.test', pass: 'simulation' },
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
    connectionTimeout: 5000,
    socketTimeout: 8000
  })
  const states = new Map<string, Result>(to.map((a) => [a, 'unknown']))
  let code = 0,
    temporary = false
  try {
    const info = await smtp.sendMail({ envelope: { from, to }, raw })
    code = Number(info.response.slice(0, 3))
    for (const a of info.accepted) if (code === 250) states.set(String(a), 'accepted')
    for (const a of info.rejected) states.set(String(a), 'failed')
  } catch (err) {
    const e = err as { responseCode?: number; command?: string; rejected?: string[] }
    code = e.responseCode ?? 0
    if (code >= 400 && code < 600 && ['MAIL FROM', 'RCPT TO', 'DATA'].includes(e.command ?? '')) {
      temporary = code < 500
      for (const a of to) states.set(a, 'failed')
    }
  } finally {
    smtp.close()
    peer.close()
  }
  return { states, code, temporary, channel: 'smtp' as const }
}
