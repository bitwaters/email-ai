import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeFile, rename } from 'node:fs/promises'
export async function activate(base: string, name: string) {
  if (!/^[a-f0-9-]{36}$/.test(name)) throw Error('INPUT')
  const temp = join(base, randomUUID() + '.partial')
  await writeFile(temp, name, { flag: 'wx', mode: 0o600, flush: true })
  await rename(temp, join(base, 'current-profile'))
}
