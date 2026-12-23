import { sample } from './mail-store.mjs'
export const target = { accountId: 'gmail', folderId: 'inbox' }
export const count = 100000
export const generation = '810'
export const cutoff = 12500
export function historySource() {
  const starts = []
  return {
    starts,
    async examine() {
      return { uidValidity: generation, features: [] }
    },
    async list(query) {
      starts.push(query.afterUid)
      return {
        generation,
        complete: true,
        uids: Array.from({ length: count - query.afterUid }, (_, i) => i + query.afterUid + 1)
      }
    },
    async peek(ids) {
      return {
        generation,
        items: ids.map((n) => ({
          remoteId: String(n),
          data: {
            ...sample,
            gmailId: String(n),
            receivedAt: 10000 + n,
            subject: '回填核对 ' + n,
            text: '模拟正文 ' + n,
            messageIds: ['<sim-' + n + '@example.test>']
          }
        }))
      }
    }
  }
}
