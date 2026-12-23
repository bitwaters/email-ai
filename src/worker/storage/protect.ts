import { statfsSync } from 'node:fs'
import type Database from 'better-sqlite3'
import type { Vault } from './database.ts'

// Latch before a service can catch the write error and start another job.
export function protect(db: Database.Database, vault: Vault, onStop: () => void) {
  let stopped = false
  function stop() {
    if (stopped) return
    stopped = true
    try {
      db.pragma('query_only=ON')
    } finally {
      onStop()
    }
  }
  function watch<T extends object>(target: T, names: string[]) {
    for (const name of names) {
      const fn = Reflect.get(target, name) as (...args: unknown[]) => unknown
      Object.defineProperty(target, name, {
        value: function (...args: unknown[]) {
          try {
            const result = Reflect.apply(fn, target, args)
            if (name === 'prepare') watch(result as object, ['get', 'all', 'run'])
            return result
          } catch (error) {
            if (
              /^SQLITE_(FULL|CORRUPT|NOTADB|IOERR|READONLY)/.test(
                (error as { code?: string }).code ?? ''
              )
            )
              stop()
            throw error
          }
        }
      })
    }
  }
  watch(db, ['prepare', 'exec'])
  const check = () => {
    try {
      const s = statfsSync(vault.dir)
      if (s.bavail * s.bsize < 32 * 1024 * 1024) stop()
    } catch {
      stop()
    }
    return !stopped
  }
  if (!check()) throw Error('SPACE')
  return check
}
