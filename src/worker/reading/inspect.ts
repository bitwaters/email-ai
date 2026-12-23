import { Worker } from 'node:worker_threads'
import { join, basename } from 'node:path'
import { limits, reasons, type Finding } from '../../shared/attachments.ts'

// No file paths, credentials, database handles or IPC ports in the inspection job.
import { extraction, failure, type Extraction } from './extract.ts'
export function extractFile(name: string, mime: string, bytes: Buffer): Promise<Extraction> {
  if (bytes.length > 12 * 1024 * 1024) return Promise.resolve(failure('超限'))
  return run(name, mime, bytes, true) as Promise<Extraction>
}
export function inspect(
  name: string,
  mime: string,
  bytes: Buffer,
  launched?: (worker: Worker) => void
): Promise<Finding> {
  if (bytes.length > limits.file) return Promise.resolve('limit')
  return run(name, mime, bytes, false, launched) as Promise<Finding>
}
function run(
  name: string,
  mime: string,
  bytes: Buffer,
  extract: boolean,
  launched?: (worker: Worker) => void
): Promise<Finding | Extraction> {
  const path =
    typeof __dirname === 'string'
      ? join(__dirname, basename(__dirname) === 'chunks' ? '..' : '.', 'inspection.js')
      : new URL('./inspection.ts', import.meta.url)
  return new Promise((resolve) => {
    const worker = new Worker(path, {
      workerData: { extract, name, mime, bytes: Uint8Array.from(bytes) },
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: extract ? 192 : 96, maxYoungGenerationSizeMb: 16 }
    })
    let finished = false
    const timer = setTimeout(() => finish('limit'), limits.timeout)
    function finish(result: Finding | Extraction) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      void worker.terminate()
      resolve(
        extract && typeof result === 'string'
          ? failure(result === 'limit' ? '超限' : '解析失败')
          : result
      )
    }
    worker.once('message', (result) =>
      finish(
        extract
          ? (extraction.safeParse(result).data ?? failure())
          : Object.hasOwn(reasons, result)
            ? result
            : 'interrupted'
      )
    )
    worker.once('error', () => finish('interrupted'))
    worker.once('exit', () => finish('interrupted'))
    launched?.(worker)
  })
}
