import { z } from 'zod'
import { checkLocalDelivery } from './connection'
import { graphOnce } from './probe'

// A disposable worker for local channel verification. Nothing is exposed to preload.
const port = z.int().min(1).max(65535)
const settings = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('gmail'),
    imapPort: port,
    smtpPort: port,
    ca: z.string().max(8192),
    marker: z.string().regex(/^[a-f0-9]{32}$/)
  }),
  z.strictObject({ kind: z.literal('graph'), port })
])
process.parentPort.once('message', async ({ data }) => {
  try {
    const input = settings.parse(data)
    const result =
      input.kind === 'graph'
        ? { submission: await graphOnce(input.port) }
        : await checkLocalDelivery(
            { imapPort: input.imapPort, smtpPort: input.smtpPort, ca: Buffer.from(input.ca) },
            input.marker
          )
    process.parentPort.postMessage({ ...result, runtime: process.versions.node })
  } catch {
    process.parentPort.postMessage({ error: 'UNAVAILABLE' })
  }
})
