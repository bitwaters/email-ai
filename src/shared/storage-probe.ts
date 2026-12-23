import { z } from 'zod'

// Only fixed codes can leave the synthetic storage probe. Never forward
// database errors, native loader messages, paths or stack traces.
export const probeStage = z.enum(['open', 'core', 'publish', 'object', 'vector', 'search'])
export type ProbeStage = z.infer<typeof probeStage>
export const probeReason = z.enum([
  'ERR_DLOPEN_FAILED',
  'MODULE_NOT_FOUND',
  'ERR_CRYPTO_OPERATION_FAILED',
  'ENOENT',
  'EACCES',
  'EPERM',
  'EBUSY',
  'EEXIST',
  'EIO',
  'EINVAL',
  'ENOSPC',
  'SQLITE_ERROR',
  'SQLITE_CANTOPEN',
  'SQLITE_NOTADB',
  'SQLITE_IOERR',
  'SQLITE_READONLY',
  'SQLITE_BUSY',
  'SQLITE_AUTH',
  'SQLITE_MISUSE',
  'SQLITE_CORRUPT',
  'STORAGE',
  'UNSUPPORTED',
  'LOCKED',
  'SEARCH',
  'DISK_CHECK',
  'UNKNOWN'
])
export const probeFailure = z.strictObject({ stage: probeStage, reason: probeReason })
export function failureCode(error: unknown) {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return (
    probeReason.safeParse(code).data ??
    probeReason.safeParse(error instanceof Error ? error.message : undefined).data ??
    'UNKNOWN'
  )
}
