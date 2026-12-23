import { app, safeStorage, utilityProcess } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import { unlockProbe } from './vault'
import { sample } from '../shared/messages'
import { probeFailure } from '../shared/storage-probe'

// This report travels only from the verification worker to Main. Do not export
// raw message DTOs, paths, addresses or key material as installation evidence.
const id = z.literal(sample.id)
const report = z.strictObject({
  created: z.boolean(),
  sqlite: z.string().regex(/^\d+\.\d+\.\d+$/),
  sqlcipher: z.string().regex(/^\d+\.\d+\.\d+( community)?$/),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  id,
  fts5: id,
  exact: id,
  vector: z.strictObject({ version: z.literal('v0.1.9'), id, distance: z.literal(0) }).nullable()
})

// Launch separately from Playwright, whose loader requests a mock keychain.
export async function verifyStorage() {
  const worker = utilityProcess.fork(join(__dirname, 'worker.js'), [], {
    serviceName: 'Relay Probe'
  })
  const timeout = setTimeout(() => finish(1), 25000)
  function finish(code: number) {
    clearTimeout(timeout)
    worker.removeAllListeners('exit')
    worker.kill()
    app.exit(code)
  }
  worker.once('exit', (code) => {
    process.stderr.write('RELAY_PROBE worker-exit ' + code + '\n', () => finish(1))
  })
  worker.once('message', (data) => {
    const result = report.safeParse(data)
    if (!result.success) {
      const failure = probeFailure.safeParse(data)
      const summary = failure.success
        ? failure.data.stage + ' ' + failure.data.reason
        : 'invalid-report'
      process.stderr.write('RELAY_PROBE ' + summary + '\n', () => finish(1))
      return
    }
    const evidence = {
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
      version: app.getVersion(),
      electron: process.versions.electron,
      backend:
        process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : process.platform,
      ...result.data
    }
    process.stdout.write('RELAY_STORAGE ' + JSON.stringify(evidence) + '\n', () => finish(0))
  })
  try {
    await unlockProbe(worker)
  } catch {
    finish(2)
  }
}
