import type { DB } from '../ai/gateway.ts'
import { policy, requireAllowed } from '../ai/access.ts'
import type { Board, Task } from '../../shared/tasks.ts'
import { personal } from './candidates.ts'
import { view } from './store.ts'
import { rebuild } from './project.ts'
import { day, reached } from './time.ts'

export function group(items: Task[], now: number) {
  const visible = items.filter((v) => !v.history && !v.needsReview)
  const pending = visible.filter((v) => v.status === 'pending')
  const waiting = visible.filter((v) => v.status === 'waiting')
  const awake = (v: Task) => !v.timeDetails.snoozed || reached(v.timeDetails.snoozed, now)
  const late = (v: Task) => reached(v.timeDetails.due, now, true)
  const today = (v: Task) => {
    const d = v.timeDetails.due
    return (
      !!d &&
      d.precision !== 'ambiguous' &&
      (d.at !== undefined ? day(d.at) === day(now) : d.localDate === day(now, d.zone))
    )
  }
  const score = (v: Task) =>
    Number(late(v)) * 32 +
    Number(today(v)) * 16 +
    Number(v.priority === 'urgent') * 8 +
    Number(v.priority === 'important') * 4 +
    Number(v.commitment) * 2
  const ready = pending.filter(awake).sort((a, b) => score(b) - score(a) || b.updatedAt - a.updatedAt)
  const follow = waiting.filter(
    (v) => awake(v) && (v.timeDetails.snoozed || reached(v.timeDetails.followup, now))
  )
  const review = items.filter((v) => v.needsReview && !v.history && v.status !== 'done')
  const sections: Board['sections'] = []
  const used = new Set<string>()
  function add(name: string, items: Task[]) {
    const ids = items.filter((i) => !used.has(i.id)).map((i) => i.id)
    if (ids.length) sections.push({ name, ids })
    for (const id of ids) used.add(id)
  }
  add(
    '优先处理',
    ready.filter((v) => !v.commitment || late(v) || today(v))
  )
  add(
    '我的承诺',
    ready.filter((v) => v.commitment)
  )
  add('值得跟进', follow)
  add('待确认', review)
  add(
    '重要动态',
    visible.filter((v) => v.change && day(v.updatedAt) === day(now))
  )
  add('等对方', waiting.filter(awake))
  add(
    '已自动完成',
    visible.filter((v) => v.status === 'done' && v.automatic && day(v.updatedAt) === day(now))
  )
  const counts = {
    pending: pending.length,
    today: pending.filter(today).length,
    late: pending.filter(late).length,
    follow: follow.length,
    review: review.length,
    commitment: pending.filter((v) => v.commitment).length,
    waiting: waiting.length
  }
  return { counts, sections }
}
export function preferences(db: DB, a: string) {
  const me = personal(db, a)
  const revision = Number(
    db
      .prepare('SELECT revision FROM rules WHERE id=?')
      .pluck()
      .get('tasks:' + a) ?? 0
  )
  return {
    accountId: a,
    revision,
    name: me.name,
    zone: me.zone,
    disclose: me.disclose,
    mode: me.mode as 'simple' | 'manual' | 'off'
  }
}
export function destination(db: DB) {
  const row = db.prepare("SELECT revision,value_json FROM settings WHERE key='digestPush'").get() as
    { revision: number; value_json: string } | undefined
  return {
    revision: row?.revision ?? 0,
    target: (row ? JSON.parse(row.value_json) : 'disabled') as Board['target']
  }
}
export function configure(db: DB, input: Board['preferences'][number] | { target: Board['target'] }) {
  if ('target' in input)
    db.prepare(
      "INSERT INTO settings VALUES('digestPush',?,1) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, revision=revision+1"
    ).run(JSON.stringify(input.target))
  else {
    const { accountId: a, revision, ...value } = input
    requireAllowed(policy(db, a).active)
    if (preferences(db, a).revision !== revision) throw Error('CONFLICT')
    day(Date.now(), value.zone)
    db.prepare(
      "INSERT INTO rules VALUES(?,?,'tasks','{}',?,?,1) ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json, revision=revision+1"
    ).run('tasks:' + a, a, JSON.stringify(value), revision + 1)
  }
  return true
}
export function board(db: DB, now = Date.now(), partial: (a: string) => boolean = () => false): Board {
  const accounts = db
    .prepare('SELECT id FROM accounts WHERE disconnected=0 ORDER BY id')
    .pluck()
    .all() as string[]
  const items = accounts.flatMap((a) => rebuild(db, a).map(view))
  return {
    items,
    ...group(items, now),
    localDay: day(now),
    updatedAt: now,
    preferences: accounts.map((a) => preferences(db, a)),
    target: destination(db).target,
    incomplete: !accounts.length || accounts.some(partial),
    disabled: accounts.some((a) => {
      const c = policy(db, a).config
      return !c.enabled || !c.analysis
    })
  }
}
