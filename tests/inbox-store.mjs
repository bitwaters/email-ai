import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { mailStore } from './mail-store.mjs'
import { inboxService } from '../src/worker/mail/inbox.ts'
import { messageList } from '../src/shared/inbox.ts'

export function mailbox(t, opts = {}) {
  const { db, vault } = mailStore(t)
  db.prepare("UPDATE accounts SET created_at=?,disconnected=provider='graph'").run(
    opts.now ?? Date.now()
  )
  db.exec("UPDATE folders SET name='项目资料',purpose=null WHERE id='project'")
  const changes = []
  const inbox = inboxService(
    db,
    (id, state) => changes.push([id, state]),
    opts.downloads ? { ...opts, vault } : opts
  )
  const list = async (accountId, filters = {}) => {
    const result = await inbox.dispatch({
      kind: 'messages:list',
      input: { accountIds: [accountId], ...filters }
    })
    assert.ok(result.ok)
    return messageList.parse(result.value)
  }
  const wait = async (id, state) => {
    for (let i = 0; i < 1000; i++) {
      if (inbox.status(id).state === state) return inbox.status(id)
      await pause(5)
    }
    assert.fail(JSON.stringify(inbox.status(id)) + ' expected ' + state)
  }
  const run = (accountId, mode) => inbox.dispatch({ kind: 'sync:run', input: { accountId, mode } })
  t.after(() => inbox.close())
  return { db, vault, inbox, wait, changes, list, run }
}
