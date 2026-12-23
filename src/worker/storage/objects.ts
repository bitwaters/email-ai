import { checkBytes } from './scan.ts'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { link, mkdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { derive, type Vault } from './database.ts'

export const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

function objectPath(dir: string, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('INPUT')
  return join(dir, 'objects', id)
}

async function decrypt(path: string, key: Buffer) {
  const file = await readFile(path)
  if (file.length < 28) throw Error('STORAGE')
  const decipher = createDecipheriv('aes-256-gcm', key, file.subarray(0, 12))
  decipher.setAuthTag(file.subarray(-16))
  return Buffer.concat([decipher.update(file.subarray(12, -16)), decipher.final()])
}

export async function readObject(vault: Vault, account: string, id: string) {
  const key = derive(vault.key, 'file/' + account + '/' + id)
  try {
    return await decrypt(objectPath(vault.dir, id), key)
  } finally {
    key.fill(0)
  }
}

export async function publish(vault: Vault, account: string, data: Buffer, id: string = randomUUID()) {
  await mkdir(join(vault.dir, 'objects'), { recursive: true, mode: 0o700 })
  const path = objectPath(vault.dir, id)
  const temp = path + '.part'
  const key = derive(vault.key, 'file/' + account + '/' + id)
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  async function* encrypt() {
    yield nonce
    for (let i = 0; i < data.length; i += 65536) yield cipher.update(data.subarray(i, i + 65536))
    yield cipher.final()
    yield cipher.getAuthTag()
  }
  try {
    await pipeline(encrypt(), createWriteStream(temp, { flags: 'wx', mode: 0o600, flush: true }))
    if (vault.marker) checkBytes(await readFile(temp), vault.marker)
    if (!(await decrypt(temp, key)).equals(data)) throw Error('STORAGE')
    await link(temp, path)
    return id
  } finally {
    key.fill(0)
    await unlink(temp).catch(() => {})
  }
}

export async function discard(vault: Vault, key: string) {
  const path = objectPath(vault.dir, key)
  for (const candidate of [path, path + '.part'])
    await unlink(candidate).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
}

const publishing = new WeakMap<object, Set<string>>()
export function activeObjects(db: object) {
  let keys = publishing.get(db)
  if (!keys) {
    keys = new Set<string>()
    publishing.set(db, keys)
  }
  return keys
}
