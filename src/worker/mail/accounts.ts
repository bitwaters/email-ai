import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type Database from 'better-sqlite3'
import {
  fail,
  presets,
  profile,
  settings as parseSettings,
  type Account,
  type Operation,
  type Provider,
  type Response
} from '../../shared/accounts.ts'
import { inspectConnection } from './connection.ts'
import { simulate } from './simulator.ts'

const report = z.strictObject({
  version: z.literal(1),
  features: z.array(z.string()),
  differences: z.array(z.string()),
  proxy: z.string(),
  receive: z.string(),
  send: z.string(),
  auth: z.enum(['oauth2', 'authorization-code'])
})
type Probe = Awaited<ReturnType<typeof testAccount>>
type Configuration = Omit<Provider, 'credentialHandle'>
const successful = (result: Probe) => result.receive === '通过' && result.send === '通过'

export async function testAccount(input: Configuration) {
  const { imap, smtp, proxy } = input.settings
  const starttls = { imap: imap.security === 'starttls', smtp: smtp.security === 'starttls' }
  const peer = await simulate({ provider: input.preset === 'gmail' ? 'gmail' : '163', starttls, proxy })
  try {
    const token = randomUUID()
    const identity =
      input.preset === 'gmail'
        ? { provider: 'gmail' as const, address: input.address, accessToken: token }
        : { provider: '163' as const, address: input.address, authorizationCode: token }
    const result = await inspectConnection(identity, {
      ...peer.fixture,
      login: { imap: imap.login, smtp: smtp.login }
    })
    for (const protocol of ['imap', 'smtp'] as const) {
      const server = input.settings[protocol]
      const port = protocol === 'imap' ? (starttls.imap ? 143 : 993) : starttls.smtp ? 587 : 465
      const key = protocol === 'imap' ? 'receive' : 'send'
      if (proxy !== 'direct' && (!peer.commands.includes('PROXY ' + protocol) || proxy === 'broken'))
        result[key] = '代理不可用，已停止连接'
      else if (server.host !== protocol + '.example.test' || server.port !== port)
        result[key] = '模拟服务未开通，请检查主机和端口'
      else if (server.login !== input.address) result[key] = '登录名与模拟授权不符'
    }
    if (result.receive === '通过') {
      const missing = ['sent', 'drafts', 'trash', 'junk'].filter(
        (role) => !result.folders.some((f) => f.purpose === role)
      )
      if (missing.length) result.warnings.push('部分目录未确认，已禁用对应的远程操作')
      if (input.preset === 'gmail' && !result.features.includes('X-GM-EXT-1'))
        result.warnings.push('未识别 Gmail 标签能力')
      if (input.preset === '163' && !result.features.includes('ID'))
        result.warnings.push('未识别 IMAP ID 握手能力')
    }
    return result
  } finally {
    peer.close()
  }
}

function publicCheck({ receive, send, warnings }: Probe): Response {
  return { ok: true, value: { receive, send, warnings } }
}

export function accountService(db: Database.Database) {
  let grant:
    | {
        id: string
        address: string
        preset: string
        reconnect?: string
        expires: number
        verified?: { snapshot: string; result: Probe }
      }
    | undefined
  function list(): Account[] {
    const rows = db
      .prepare(
        `SELECT a.disconnected,a.id AS accountId,a.address,a.provider,a.profile_json,a.revision,c.capabilities_json
        FROM accounts a LEFT JOIN account_capabilities c ON a.id=c.account_id ORDER BY a.created_at,a.id`
      )
      .all() as {
      accountId: string
      address: string
      provider: string
      disconnected: number
      profile_json: string
      revision: number
      capabilities_json: string | null
    }[]
    return rows.map(({ disconnected, profile_json, capabilities_json, provider, ...account }) => {
      const caps = capabilities_json && report.parse(JSON.parse(capabilities_json))
      const ok = caps && caps.receive === '通过' && caps.send === '通过'
      return {
        ...account,
        label: profile.parse(JSON.parse(profile_json)).label,
        capabilities: [provider, ...(ok ? [...caps.features, caps.auth, 'proxy:' + caps.proxy] : [])],
        state: disconnected ? 'disconnected' : ok ? 'connected' : 'needs_review'
      }
    })
  }
  function cache(id: string, input: Configuration, result: Probe) {
    const { features, receive, send, warnings: differences, folders } = result
    const data = report.parse({
      version: 1,
      features,
      differences,
      receive,
      send,
      proxy: input.settings.proxy,
      auth: input.preset === 'gmail' ? 'oauth2' : 'authorization-code'
    })
    db.prepare(
      `INSERT INTO account_capabilities VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE
      SET checked_at=excluded.checked_at,capabilities_json=excluded.capabilities_json`
    ).run(id, Date.now(), JSON.stringify(data))
    // Keep old folder IDs and locations. Never leave a stale write target.
    db.prepare('UPDATE folders SET purpose=NULL WHERE account_id=?').run(id)
    if (!successful(result)) return
    const upsert = db.prepare(`INSERT INTO folders VALUES (?,?,?,?,?) ON CONFLICT(account_id,remote_key)
       DO UPDATE SET name=excluded.name,purpose=excluded.purpose`)
    for (const f of folders) upsert.run(id, randomUUID(), f.remote, f.name, f.purpose ?? null)
  }
  return async (op: Extract<Operation, { kind: `accounts:${string}` }>): Promise<Response> => {
    switch (op.kind) {
      case 'accounts:inspectRemoval':
      case 'accounts:remove':
        return fail('POLICY')
      case 'accounts:list':
        return { ok: true, value: list() }
      case 'accounts:presets':
        return { ok: true, value: presets }
      case 'accounts:folders': {
        const { accountId } = op.input
        if (!db.prepare('SELECT id FROM accounts WHERE id=?').get(accountId)) return fail('POLICY')
        const rows = db
          .prepare(
            `SELECT id,name,purpose,(SELECT COUNT(DISTINCT l.message_id) FROM message_locations l JOIN messages m USING(account_id)
          WHERE l.account_id=f.account_id AND m.id=l.message_id AND l.folder_id=f.id AND m.local_archived=0 AND l.active=1
          AND json_extract(l.flags_json,'$.seen')=0) AS unread FROM folders f WHERE account_id=? ORDER BY name`
          )
          .all(accountId) as { id: string; name: string; purpose: string | null; unread: number }[]
        return {
          ok: true,
          value: rows.map((f) => ({
            accountId,
            id: f.id,
            name: f.name,
            unread: f.unread,
            ...(f.purpose ? { purpose: f.purpose } : {})
          }))
        }
      }
      case 'accounts:authorize': {
        const reconnect = db
          .prepare('SELECT id FROM accounts WHERE address=? AND provider=? AND disconnected=1')
          .pluck()
          .get(op.input.address, op.input.preset) as string | undefined
        grant = { id: randomUUID(), reconnect, ...op.input, expires: Date.now() + 5 * 60000 }
        return { ok: true, value: { credentialHandle: grant.id } }
      }
      case 'accounts:test':
      case 'accounts:save': {
        const input = op.input
        if (!('credentialHandle' in input)) {
          const { refreshAccountId: id, revision } = input.settings
          const find = db.prepare(
            'SELECT * FROM accounts WHERE id=? AND address=? AND provider=? AND revision=?'
          )
          const params = [id, input.address, input.preset, revision]
          const row = find.get(...params) as
            | {
                disconnected: number
                profile_json: string
                connection_json: string
                storage: string
                retention: string
              }
            | undefined
          if (!row) return fail('POLICY')
          if (row.disconnected) {
            if (
              !grant ||
              grant.reconnect !== id ||
              grant.id !== input.settings.reauthorization ||
              grant.expires <= Date.now()
            )
              return fail('AUTH')
            grant = undefined
          }
          const settings = parseSettings.parse({
            ...JSON.parse(row.connection_json),
            profile: JSON.parse(row.profile_json),
            storage: row.storage,
            retention: row.retention
          })
          const config = { ...input, settings }
          const result = await testAccount(config)
          if (!find.get(...params)) return fail('POLICY')
          db.transaction(() => {
            if (row.disconnected && successful(result))
              db.prepare('UPDATE accounts SET disconnected=0,revision=revision+1 WHERE id=?').run(id)
            if (!row.disconnected || successful(result)) cache(id, config, result)
          })()
          return publicCheck(result)
        }
        const { preset, address, settings, credentialHandle } = input
        const current = grant
        if (
          !current ||
          current.id !== credentialHandle ||
          current.address !== address ||
          current.preset !== preset ||
          current.expires <= Date.now()
        )
          return fail('AUTH')
        const snapshot = JSON.stringify(input)
        if (op.kind === 'accounts:test') {
          current.verified = undefined
          const result = await testAccount(input)
          if (successful(result)) current.verified = { snapshot, result }
          return publicCheck(result)
        }
        if (current.verified?.snapshot !== snapshot) return fail('AUTH')
        const { result } = current.verified
        grant = undefined
        if (db.prepare('SELECT 1 FROM accounts WHERE address=?').get(address)) return fail('CONFLICT')
        const { profile, storage, retention, ...connection } = settings
        const id = randomUUID()
        db.transaction(() => {
          db.prepare(
            `INSERT INTO accounts(id,address,provider,protocol,connection_json,profile_json,storage,retention,created_at)
          VALUES (?,?,?,'imap_smtp',?,?,?,?,?)`
          ).run(
            id,
            address,
            preset,
            JSON.stringify(connection),
            JSON.stringify(profile),
            storage,
            retention,
            Date.now()
          )
          cache(id, input, result)
        })()
        return { ok: true, value: list().find((a) => a.accountId === id)! }
      }
    }
  }
}
