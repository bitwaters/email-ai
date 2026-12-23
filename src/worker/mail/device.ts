import type Database from 'better-sqlite3'
import { sampleMail, type SimAccount, type SimFolder, type Letter } from './sample-mail.ts'
import type { Location } from './identity.ts'

// The simulated provider is separate from each client's local state. Tests can
// mount the same provider on two clients with different SQLCipher databases.
export type Position = { folder: string; uid: number }
export type Flag = 'seen' | 'starred'
type Event = Position &
  (
    | { kind: 'mark'; flag: Flag; value: boolean }
    | { kind: 'relocate'; to: Position; operation?: string }
    | { kind: 'copy'; to: Position; operation: string }
    | { kind: 'deleted'; operation: string }
    | { kind: 'expunge'; to: Position; operation: string }
    | { kind: 'removed' }
  )
type ProviderEntry = Letter & { prior?: Position[]; deleted?: string; operation?: string }
export function simulatedProvider(store: Database.Database, seed: typeof sampleMail = sampleMail) {
  const events = store
    .prepare('SELECT event_json FROM simulation_events WHERE account_id=? ORDER BY seq')
    .pluck()
  const append = store.prepare('INSERT INTO simulation_events(account_id,event_json) VALUES(?,?)')
  function snapshot(account: SimAccount) {
    const data: Map<string, ProviderEntry[]> = seed(account)
    const sent = store
      .prepare('SELECT uid,mail_json FROM simulated_sent WHERE account_id=? ORDER BY uid')
      .all(account.id) as { uid: number; mail_json: string }[]
    if (sent.length)
      data.set('sent', [
        ...(data.get('sent') ?? []),
        ...sent.map((r) => ({ uid: r.uid, mail: JSON.parse(r.mail_json), files: {} }))
      ])
    const removed: Position[] = []
    const commands: string[] = []
    const high = new Map([...data].map(([name, rows]) => [name, Math.max(0, ...rows.map((r) => r.uid))]))
    const find = (p: Position) => data.get(p.folder)?.find((r) => r.uid === p.uid)
    for (const json of events.all(account.id)) {
      const event: Event = JSON.parse(String(json))
      const row = find(event)
      if (!row) throw Error('STALE_LOCATION')
      if ('to' in event)
        high.set(event.to.folder, Math.max(high.get(event.to.folder) ?? 0, event.to.uid))
      if (event.kind === 'copy') {
        commands.push('UID COPY ' + event.uid + ' ' + event.to.folder)
        data.set(event.to.folder, [
          ...(data.get(event.to.folder) ?? []),
          {
            ...row,
            mail: { ...row.mail },
            uid: event.to.uid,
            operation: event.operation,
            prior: [...(row.prior ?? []), { folder: event.folder, uid: event.uid }]
          }
        ])
        continue
      }
      if (event.kind === 'deleted') {
        commands.push('UID STORE ' + event.uid + ' +FLAGS.SILENT (\\Deleted)')
        row.deleted = event.operation
        continue
      }
      if (event.kind === 'expunge') {
        commands.push('UID EXPUNGE ' + event.uid)
        data.set(
          event.folder,
          data.get(event.folder)!.filter((r) => r.uid !== event.uid)
        )
        continue
      }
      if (event.kind === 'removed') {
        removed.push(...(row.prior ?? []), { folder: event.folder, uid: event.uid })
        data.set(
          event.folder,
          data.get(event.folder)!.filter((r) => r.uid !== event.uid)
        )
        continue
      }
      if (event.kind === 'mark') row.mail[event.flag] = event.value
      else {
        const { folder, uid, to } = event
        if (event.operation) commands.push('UID MOVE ' + uid + ' ' + to.folder)
        data.set(
          folder,
          data.get(folder)!.filter((r) => r.uid !== uid)
        )
        data.set(to.folder, [
          ...(data.get(to.folder) ?? []),
          {
            ...row,
            operation: event.operation,
            uid: to.uid,
            prior: [...(row.prior ?? []), { folder, uid }]
          }
        ])
      }
      row.mail.version = String(Number(row.mail.version) + 1)
    }
    return { data, find, removed, commands, nextUid: (folder: string) => (high.get(folder) ?? 0) + 1 }
  }
  const apply = store.transaction((account: SimAccount, event: Event, base: string) => {
    const device = snapshot(account)
    const row = device.find(event)
    if (!row || row.mail.version !== base) return false
    if (
      event.kind === 'expunge' &&
      (!event.operation ||
        row.deleted !== event.operation ||
        device.find(event.to)?.operation !== event.operation)
    )
      return false
    if (event.kind === 'deleted' && row.deleted) return false
    if (
      (event.kind === 'relocate' || event.kind === 'copy') &&
      (device.find(event.to) ||
        event.to.folder === event.folder ||
        event.to.uid < device.nextUid(event.to.folder))
    )
      return false
    append.run(account.id, JSON.stringify(event))
    return true
  })
  return { snapshot, apply: apply.immediate }
}

export function movementProof(db: Database.Database) {
  const mappings = new Map<string, Map<string, Location[]>>()
  const live = new Map<string, Set<string>>()
  const locationKey = (folderId: string, remoteId: string) => folderId + ':' + remoteId
  function previous(where: Location) {
    if (where.generation !== '1') return []
    return mappings.get(where.accountId)?.get(locationKey(where.folderId, where.remoteId)) ?? []
  }
  function load(accountId: string, folders: SimFolder[], data: Map<string, ProviderEntry[]>) {
    const ids = new Map(folders.map((f) => [f.purpose ?? f.name, f.id]))
    const table = new Map<string, Location[]>()
    mappings.set(accountId, table)
    const present = new Set<string>()
    live.set(accountId, present)
    for (const [name, rows] of data) {
      const id = ids.get(name)
      if (!id) continue
      for (const row of rows) {
        present.add(locationKey(id, String(row.uid)))
        if (!row.prior) continue
        const old = row.prior.flatMap((p) =>
          ids.has(p.folder)
            ? [{ accountId, folderId: ids.get(p.folder)!, generation: '1', remoteId: String(p.uid) }]
            : []
        )
        table.set(locationKey(id, String(row.uid)), old)
      }
    }
  }
  // Absence from a page is never evidence of a deletion. Retire only an
  // explicitly moved source after its exact destination was reconciled.
  const retire = db.prepare(`UPDATE message_locations SET active=0
 WHERE account_id=? AND folder_id=? AND generation=? AND remote_id=? AND active=1
 AND message_id=(SELECT message_id FROM current_locations WHERE account_id=? AND folder_id=? AND generation='1' AND remote_id=?)`)
  const finish = db.transaction((accountId: string) => {
    for (const [target, old] of mappings.get(accountId) ?? []) {
      const [folder, uid] = target.split(':')
      for (const p of old)
        if (!live.get(accountId)?.has(locationKey(p.folderId, p.remoteId)))
          retire.run(accountId, p.folderId, p.generation, p.remoteId, accountId, folder, uid)
    }
  })
  return { previous, load, finish }
}
