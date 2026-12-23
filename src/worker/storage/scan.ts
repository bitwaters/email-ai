import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function checkBytes(bytes: Buffer, marker: string) {
  if (!bytes.length || bytes.includes(marker) || bytes.includes(Buffer.from(marker, 'utf16le'))) {
    throw Error('DISK_CHECK')
  }
}

// WAL and unpublished file objects disappear on close or publication.
export function scanWal(dir: string, name: 'core' | 'search' | 'vector', marker: string) {
  checkBytes(readFileSync(join(dir, name + '.db-wal')), marker)
}
