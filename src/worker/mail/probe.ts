import { createTransport } from 'nodemailer'
import { request } from 'node:http'

// Stage 0 only: these probes have no credentials, arbitrary hosts or user content.
export const sender = 'from@example.test'
export const recipient = 'to@example.test'
const host = '127.0.0.1'
type Outcome = 'accepted' | 'unknown'

export async function smtpOnce(port: number, now: number): Promise<Outcome> {
  // Non-pooled SMTP has no queue to reinsert a message on disconnect.
  const smtp = createTransport({
    host,
    port,
    pool: false,
    secure: false,
    name: 'relay.example.test',
    connectionTimeout: 3000,
    greetingTimeout: 3000,
    socketTimeout: 3000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false
  })
  try {
    const info = await smtp.sendMail({
      envelope: { from: sender, to: [recipient] },
      from: sender,
      to: recipient,
      messageId: '<probe-' + now + '@example.test>',
      date: new Date(now),
      subject: 'probe',
      text: 'test'
    })
    return info.accepted.length === 1 && info.response.startsWith('250') ? 'accepted' : 'unknown'
  } catch {
    return 'unknown'
  } finally {
    smtp.close()
  }
}

export function graphOnce(port: number, to: string[] = [recipient]): Promise<Outcome> {
  // One request, no retry middleware, redirects or reused socket.
  return new Promise((resolve) => {
    const body = JSON.stringify({
      message: {
        subject: 'probe',
        body: { contentType: 'Text', content: 'test' },
        toRecipients: to.map((address) => ({ emailAddress: { address } }))
      },
      saveToSentItems: true
    })
    const req = request(
      {
        host,
        port,
        method: 'POST',
        path: '/v1.0/me/sendMail',
        agent: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        signal: AbortSignal.timeout(3000)
      },
      (response) => {
        response.resume()
        resolve(response.statusCode === 202 ? 'accepted' : 'unknown')
      }
    )
    req.once('error', () => resolve('unknown'))
    req.end(body)
  })
}
