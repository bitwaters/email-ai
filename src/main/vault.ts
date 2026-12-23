import { app, MessageChannelMain, safeStorage, type UtilityProcess } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { waitForWindowsState } from './windows-state'

// Probes and synthetic accounts cannot share keys, data or recovery state.
export async function unlockProbe(
  worker: UtilityProcess,
  scope: 'phase-0' | 'simulated' = 'phase-0',
  job?: { kind: string; ticket: string; input: unknown }
) {
  if (app.commandLine.hasSwitch('relay-deny-unlock')) throw Error('LOCKED')
  if (
    process.platform === 'linux' &&
    ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
  )
    throw Error('LOCKED')
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw Error('LOCKED')
  if (!job && process.platform === 'win32') await waitForWindowsState(app.getPath('userData'))
  const dir = scope === 'simulated' ? await profileDirectory() : join(app.getPath('userData'), scope)
  const envelope = join(dir, 'protected-key')
  let fresh = false
  if (!job && dir === join(app.getPath('userData'), scope))
    try {
      await mkdir(dir, { mode: 0o700 })
      fresh = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  if (fresh) {
    const wrapped = await safeStorage.encryptStringAsync(randomBytes(32).toString('hex'))
    await writeFile(envelope, wrapped, { flag: 'wx', mode: 0o600, flush: true })
  }
  const { result } = await safeStorage.decryptStringAsync(await readFile(envelope))
  if (!/^[a-f0-9]{64}$/.test(result)) throw Error('LOCKED')
  const { port1, port2 } = new MessageChannelMain()
  worker.postMessage(job ?? { kind: scope === 'phase-0' ? 'unlock' : 'open-simulation' }, [port2])
  const key = Buffer.from(result, 'hex')
  try {
    const marker = scope === 'phase-0' && app.commandLine.getSwitchValue('relay-test-marker')
    if (marker && !/^[a-f0-9]{32}$/.test(marker)) throw Error('INPUT')
    port1.postMessage({
      dir,
      fresh,
      key,
      marker,
      testGap: app.commandLine.hasSwitch('relay-test-gap'),
      bodyProbe: app.commandLine.hasSwitch('relay-probe-body')
    })
  } finally {
    key.fill(0)
    port1.close()
  }
}

export async function profileDirectory() {
  const base = app.getPath('userData')
  try {
    const id = await readFile(join(base, 'current-profile'), 'utf8')
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('STORAGE')
    return join(base, id)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return join(base, 'simulated')
  }
}
