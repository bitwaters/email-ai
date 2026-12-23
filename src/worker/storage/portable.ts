import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  catchUp,
  catalog,
  configured,
  createMedium,
  openMedium,
  pin,
  rememberMedium,
  saveExternal
} from './medium.ts'
import { planRestore } from './restore.ts'
import { derive, type Vault } from './database.ts'
import type { Operation } from '../../shared/accounts.ts'
import type Database from 'better-sqlite3'

export function drive(db: Database.Database, v: Vault) {
  let busy = false
  async function run(
    input: Extract<Operation, { kind: 'storage:drive' }>['input'],
    files?: { dir: string; key: string }
  ) {
    if (busy) throw Error('CONFLICT')
    busy = true
    try {
      if (input.action === 'due') {
        await catchUp(db, v)
        return
      }
      const create = input.action === 'configure' || input.action === 'migration'
      const media =
        create && files ? await createMedium(files.dir, files.key, input.hours) : await configured(db, v)
      if (!media) {
        if (input.action === 'list') return { hours: 0, points: [] }
        throw Error('STORAGE')
      }
      try {
        if (input.action === 'pin') await pin(media, input.id, input.value)
        if (create || input.action === 'take') {
          await saveExternal(db, v, media)
          if (input.action === 'configure') await rememberMedium(db, v, media)
        }
        return {
          hours: media.hours,
          points: (await catalog(media)).map((p) => ({
            id: p.id,
            at: p.at,
            protected: p.protected,
            files: p.files.length,
            omitted: p.omitted,
            missing: p.missing
          }))
        }
      } finally {
        media.key.fill(0)
      }
    } finally {
      busy = false
    }
  }
  return {
    run,
    get busy() {
      return busy
    }
  }
}
type Session = {
  current?: Vault
  target?: Vault
  dir?: string
  file?: string
  localId?: string
  scope: 'full' | 'memory' | 'attachments'
}
export async function portable(
  s: Session,
  confirm: (summary: unknown) => Promise<string>,
  openCurrent: (v: Vault) => Promise<Database.Database>
) {
  const local = s.current
  const root =
    s.localId && local
      ? {
          dir: join(local.dir, 'recovery-points'),
          key: derive(local.key, 'recovery-points'),
          fresh: false
        }
      : await openMedium(s.dir!, s.file!)
  try {
    let id = s.localId
    if (!id && 'hours' in root) {
      const options = await catalog(root)
      if (!options.length) throw Error('INCOMPLETE')
      if (options.length === 1) id = options[0]!.id
      else {
        const selected = await confirm({
          points: options.map((p) => ({ id: p.id, at: p.at, files: p.files.length }))
        })
        id = options.find((p) => p.id === selected)?.id
      }
    }
    if (!id) throw Error('INPUT')
    const plan = await planRestore(root, id, s.scope, local, openCurrent)
    const token = await confirm(plan.summary)
    await plan.apply(token, s.target)
    return randomUUID()
  } finally {
    root.key.fill(0)
    local?.key.fill(0)
    s.target?.key.fill(0)
  }
}
