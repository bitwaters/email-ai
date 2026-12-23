import { mailStore, where, sample } from './mail-store.mjs'
import { identityStore } from '../src/worker/mail/identity.ts'
import { summaries } from '../src/worker/ai/brief.ts'
import { simulate } from '../src/worker/ai/simulated.ts'
import { preferences } from '../src/worker/ai/assistant.ts'
export const invoice =
  'Pouvez-vous confirmer la remise de 8 % sur le montant TTC de la facture n°2026-0412 ?\nMerci de transmettre la facture corrigée avant ce vendredi.\nLes 200 cartons seront-ils expédiés mercredi prochain ?'
export const day = 86400000,
  base = Date.UTC(2026, 11, 21, 8)
export function tasks(t, existing) {
  const store = existing ?? mailStore(t),
    { db } = store
  const id = identityStore(db)
  let seq = 300,
    now = base
  for (const a of ['gmail', '163', 'graph']) {
    db.prepare('UPDATE accounts SET created_at=?,profile_json=? WHERE id=?').run(
      base - 1000,
      JSON.stringify({
        version: 1,
        label: '杨工',
        aliases: ['alt-' + a + '@example.test'],
        signature: ''
      }),
      a
    )
    preferences(db, a, { ...preferences(db, a), enabled: true })
  }
  const calls = []
  const analyze = summaries(
    db,
    async (m, i) => {
      calls.push(i)
      return { candidate: simulate(m, i), usage: { input: 10, output: 10 } }
    },
    () => now
  )
  const put = (text, options = {}) => {
    const { accountId = 'gmail', folder = 'inbox', at = now, subject = '来信' + seq, ...rest } = options
    const mail = {
      ...sample,
      subject,
      text,
      sentAt: at,
      receivedAt: at,
      from: 'client@example.test',
      to: [accountId + '@example.test'],
      messageIds: ['<mail' + seq + '@example.test>'],
      ...rest
    }
    const ref = { accountId, id: id.store(where(accountId, seq++, folder), mail), revision: 1 }
    now += 60000
    return ref
  }
  const receive = async (...args) => {
    const ref = put(...args)
    await analyze(ref)
    return ref
  }
  const sent = (text, to = 'client@example.test', options = {}) =>
    put(text, {
      folder: 'sent',
      from: (options.accountId ?? 'gmail') + '@example.test',
      to: [to],
      ...options
    })
  return { ...store, analyze, put, receive, sent, calls, clock: () => now }
}
