import { openCore } from './mail-store.mjs'
import { synchronizer } from '../src/worker/mail/sync.ts'
import { historySource, target, cutoff } from './history-source.mjs'

process.once('message', async (vault) => {
  const db = openCore(vault)
  vault.key.fill(0)
  // The parent will kill us after 120 writes in the next uncommitted page.
  db.function('stop_here', () => {
    process.send('uncommitted')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000)
    throw Error('test timeout')
  })
  db.exec(
    `CREATE TEMP TRIGGER interrupt AFTER INSERT ON messages WHEN NEW.provider_key='gmail:${cutoff + 120}' BEGIN SELECT stop_here(); END`
  )
  await synchronizer(db).imap(target, historySource())
  throw Error('missing interruption')
})
