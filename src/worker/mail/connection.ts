import { discoverFolders, type Folder } from './folders.ts'
import { ImapFlow } from 'imapflow'
import { createTransport } from 'nodemailer'
import manifest from '../../../package.json' with { type: 'json' }
import presets from '../../../resources/mail-presets.json' with { type: 'json' }

type Identity =
  | { provider: 'gmail'; address: string; accessToken: string }
  | { provider: '163'; address: string; authorizationCode: string }
export type TestEndpoint = {
  imapPort: number
  smtpPort: number
  ca: Buffer
  proxyPort?: number
  starttls?: { imap: boolean; smtp: boolean }
  login?: { imap: string; smtp: string }
}

function connection(identity: Identity, fixture?: TestEndpoint) {
  const user = identity.address
  const preset = presets[identity.provider]
  if (fixture && !user.endsWith('@example.test')) throw Error('POLICY')
  const tls = fixture ? { ca: fixture.ca, servername: 'localhost' } : {}
  const proxy = fixture?.proxyPort ? 'http://127.0.0.1:' + fixture.proxyPort : undefined
  const imap = () =>
    new ImapFlow({
      host: fixture ? '127.0.0.1' : preset.imap,
      port: fixture?.imapPort ?? 993,
      secure: !fixture?.starttls?.imap,
      doSTARTTLS: fixture?.starttls?.imap || undefined,
      tls,
      proxy,
      logger: false,
      disableAutoIdle: true,
      disableCompression: true,
      clientInfo: { name: 'Relay', vendor: 'Relay', version: manifest.version },
      auth:
        identity.provider === 'gmail'
          ? { user, accessToken: identity.accessToken }
          : { user: fixture?.login?.imap ?? user, pass: identity.authorizationCode },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    })
  const smtp = () =>
    createTransport({
      host: fixture ? '127.0.0.1' : preset.smtp,
      port: fixture?.smtpPort ?? 465,
      secure: !fixture?.starttls?.smtp,
      requireTLS: fixture?.starttls?.smtp,
      tls,
      proxy,
      pool: false,
      forceAuth: true,
      disableFileAccess: true,
      disableUrlAccess: true,
      auth:
        identity.provider === 'gmail'
          ? { type: 'OAuth2', user, accessToken: identity.accessToken }
          : { user: fixture?.login?.smtp ?? user, pass: identity.authorizationCode },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    })
  return { imap, smtp }
}

export async function verifyConnection(identity: Identity, fixture?: TestEndpoint) {
  const result = await inspectConnection(identity, fixture)
  if (result.receive !== '通过') return { ok: false, channel: 'imap' } as const
  if (result.send !== '通过') return { ok: false, channel: 'smtp' } as const
  return { ok: true } as const
}

function reason(err: unknown) {
  const e = err as { code?: string; authenticationFailed?: boolean; responseCode?: number }
  if (e.authenticationFailed || e.code === 'EAUTH' || e.responseCode === 535)
    return '授权失效，请重新授权'
  if (/CERT|SELF_SIGNED|TLS/.test(e.code ?? '')) return '证书校验失败'
  if (e.responseCode === 421) return '服务限流，请稍后重试'
  return '网络连接失败'
}

// A login check may authenticate and examine headers, never submit an envelope.
export async function inspectConnection(identity: Identity, fixture?: TestEndpoint) {
  const endpoints = connection(identity, fixture)
  let folders: Folder[] = []
  let features: string[] = []
  async function receive(): Promise<string> {
    const imap = endpoints.imap()
    imap.on('error', () => imap.close())
    try {
      await imap.connect()
      features = [
        'X-GM-EXT-1',
        'IDLE',
        'CONDSTORE',
        'QRESYNC',
        'UIDPLUS',
        'MOVE',
        'ID',
        'SPECIAL-USE'
      ].filter((c) => imap.capabilities.has(c))
      folders = discoverFolders(await imap.list())
      const inbox = await imap.mailboxOpen('INBOX', { readOnly: true })
      if (!inbox.readOnly) return '未获得只读权限'
      if (inbox.exists && !(await imap.fetchOne('*', { uid: true }))) return '无法读取邮件标识'
      await imap.logout()
      return '通过'
    } catch (e) {
      return reason(e)
    } finally {
      imap.close()
    }
  }
  async function send(): Promise<string> {
    const smtp = endpoints.smtp()
    try {
      await smtp.verify()
      return '通过'
    } catch (e) {
      return reason(e)
    } finally {
      smtp.close()
    }
  }
  const [received, sent] = await Promise.all([receive(), send()])
  return { receive: received, send: sent, warnings: [] as string[], features, folders }
}

// Exercise the Gmail wire protocol only against our loopback fixtures.
// There is no production entry point or configurable destination for this probe.
export async function checkLocalDelivery(fixture: TestEndpoint, marker: string) {
  if (!fixture || !/^[a-f0-9]{32}$/.test(marker)) throw Error('INPUT')
  const address = 'relay@example.test'
  const endpoints = connection({ provider: 'gmail', address, accessToken: 'test-token' }, fixture)
  const smtp = endpoints.smtp()
  const messageId = '<' + marker + '@example.test>'
  let submission: 'unknown' | 'accepted' = 'unknown'
  try {
    const result = await smtp.sendMail({
      envelope: { from: address, to: [address] },
      from: address,
      to: address,
      subject: 'Relay connectivity check',
      text: 'probe',
      messageId
    })
    if (result.response.startsWith('250') && result.accepted.length === 1) submission = 'accepted'
  } catch {
    // A lost final response must never cause another submission.
  } finally {
    smtp.close()
  }
  const imap = endpoints.imap()
  imap.on('error', () => imap.close())
  let receipt: 'unverified' | 'absent' | 'received' | 'multiple' = 'unverified'
  try {
    await imap.connect()
    const inbox = await imap.mailboxOpen('INBOX', { readOnly: true })
    if (!inbox.readOnly) throw Error('POLICY')
    const ids = await imap.search({ header: { 'message-id': messageId } }, { uid: true })
    if (Array.isArray(ids)) {
      if (!ids.length) receipt = 'absent'
      else if (ids.length > 1) receipt = 'multiple'
      else {
        // SEARCH is substring based. Require an exact match on the original ID.
        const hit = await imap.fetchOne(String(ids[0]), { envelope: true }, { uid: true })
        if (hit && hit.envelope?.messageId === messageId) receipt = 'received'
      }
    }
    await imap.logout()
  } catch {
    // A failed lookup cannot turn an unknown SMTP result into a rejection.
  } finally {
    imap.close()
  }
  return { submission, receipt }
}
