import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getLoadablePath } from 'sqlite-vec'
import { defineConfig } from 'electron-vite'
import tailwind from '@tailwindcss/vite'
import { version } from './package.json'

// Only the extension installed for this target from the lockfile may load.
let vecDigest = ''
try {
  vecDigest = createHash('sha256').update(readFileSync(getLoadablePath())).digest('hex')
} catch {
  console.warn('sqlite-vec unavailable, building without semantic search')
}

export default defineConfig({
  main: {
    define: { __VEC_DIGEST__: JSON.stringify(vecDigest) },
    build: {
      rollupOptions: {
        input: {
          index: 'src/main/index.ts',
          worker: 'src/worker/index.ts',
          inspection: 'src/worker/reading/inspection.ts',
          channel: 'src/worker/mail/channel.ts'
        }
      }
    }
  },
  preload: {},
  renderer: {
    plugins: [tailwind()],
    define: { __RELAY_VERSION__: JSON.stringify(version) },
    server: { host: '127.0.0.1' }
  }
})
