import { mailStore } from './mail-store.mjs'
import { create } from '../src/worker/writing/compose.ts'
export function fixture(t) {
  const c = mailStore(t)
  c.db
    .prepare('INSERT INTO account_capabilities SELECT id,0,? FROM accounts')
    .run(JSON.stringify({ send: '通过' }))
  c.db
    .prepare('UPDATE accounts SET profile_json=?')
    .run(JSON.stringify({ version: 1, label: '林', aliases: ['lin@example.test'], signature: '林工' }))
  const { identities, parts, ...d } = create(c.db, { accountId: 'gmail', mode: 'new' })
  d.envelope.to = [{ address: 'wang@example.test' }]
  d.envelope.subject = '现场复核'
  d.editor.doc = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '核对 200 箱' }] }]
  }
  d.privateState = { notes: '私有要点', back: '隐藏回译', suggestion: '未采用' }
  return { ...c, d }
}
