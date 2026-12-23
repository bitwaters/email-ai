import { restorePoint } from '../src/worker/storage/daily.ts'
import { openCore } from './mail-store.mjs'
import { Socket } from 'node:net'
import { readFileSync } from 'node:fs'
let calls = 0
Socket.prototype.connect = () => {
  calls++
  throw Error('offline')
}
const [dir, id, destination] = process.argv.slice(2)
const keys = readFileSync(0)
const target = { dir: destination, key: keys.subarray(32), fresh: false }
await restorePoint({ dir, key: keys.subarray(0, 32), fresh: false }, id, target)
const db = openCore(target)
console.log(JSON.stringify({ calls, state: db.prepare('SELECT state FROM outbox').pluck().get() }))
db.close()
keys.fill(0)
