import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Electron #55978. On a fresh Windows profile safeStorage can report ready
// before Chromium persists its DPAPI-wrapped key. Never write Relay's first
// envelope during this gap. Only inspect the application's own Local State.
export async function waitForWindowsState(userData: string, timeout = 18_000) {
  const deadline = performance.now() + timeout
  const file = join(userData, 'Local State')
  for (;;) {
    try {
      const key = JSON.parse(await readFile(file, 'utf8'))?.os_crypt?.encrypted_key
      if (typeof key === 'string' && key.length > 0) return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('LOCKED')
    }
    if (performance.now() >= deadline) throw Error('LOCKED')
    await delay(200)
  }
}
