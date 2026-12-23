import { mailStore, sample, where } from './mail-store.mjs'
import { identityStore } from '../src/worker/mail/identity.ts'
import { gateway } from '../src/worker/ai/gateway.ts'
import { prepare, setPolicy } from '../src/worker/ai/policy.ts'
export const candidate = { kind: 'analysis', title: '请复核', bullets: [], items: [] }
export function aiStore(t) {
  const { db, vault } = mailStore(t)
  const { store } = identityStore(db)
  const now = Date.UTC(2026, 11, 10)
  let i = 0
  function mail(
    text = '请复核 R3',
    age = 1,
    account = 'gmail',
    folder = 'inbox',
    sender = 'wang@example.test'
  ) {
    const id = store(where(account, ++i, folder), {
      ...sample,
      from: sender,
      messageIds: ['<' + i + '@example.test>'],
      text,
      receivedAt: now - age * 86400000
    })
    return { id, revision: 1 }
  }
  const msg = mail()
  const job = { task: 'analysis', mode: 'manual', accountId: 'gmail', sources: [msg] }
  const calls = []
  const grant = (patch = {}, account = 'gmail') =>
    setPolicy(
      db,
      account,
      { enabled: true, providers: ['device', 'standard', 'plus', 'embed'], ...patch },
      true
    )
  const engine = (
    invoke = async () => ({ candidate, usage: { input: 10, output: 5 } }),
    timeout = 2000
  ) =>
    gateway(
      db,
      (j) => prepare(db, j, now),
      (...args) => {
        calls.push(args)
        return invoke(...args)
      },
      timeout
    )
  return { db, vault, grant, calls, now, mail, msg, job, engine }
}
