import type { When } from '../../shared/tasks.ts'
export function day(at: number, zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(at)
}
const two = (v: number) => String(v).padStart(2, '0')
const add = (d: string, n: number) => new Date(Date.parse(d) + 86400000 * n).toISOString().slice(0, 10)
export function dateOnly(d: string, zone: string, original = d): When {
  return { precision: 'date', original, localDate: d, zone }
}
// Verify wall time by round-trip. A DST gap or two matching instants must never be guessed.
function instant(localDate: string, hhmm: string, zone: string) {
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone,
    dateStyle: 'short',
    timeStyle: 'short',
    hourCycle: 'h23'
  })
  const naive = Date.parse(localDate + 'T' + hhmm + ':00Z')
  const offsets = new Set(
    [-1, 0, 1].map((n) => {
      const at = naive + n * 86400000
      return Date.parse(fmt.format(at).replace(' ', 'T') + ':00Z') - at
    })
  )
  const valid = [...offsets]
    .map((o) => naive - o)
    .filter((at) => fmt.format(at) === localDate + ' ' + hhmm)
  return valid.length === 1 ? valid[0] : undefined
}
export function parseTime(s: string, anchor: number, zone?: string): When | undefined {
  const match = s.match(
    /(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2})(?:\s*([A-Za-z_]+\/[A-Za-z_]+|UTC))?)?|(?:(\d{4})年)?(\d{1,2})\s*月\s*(\d{1,2})\s*日|下周[一二三四五六日天](?:中午)?前?|(?:本)?周[一二三四五六日天](?:中午)?前?|明天|今天|后天|下班前|下个工作日|\d{1,2}\/\d{1,2}|avant ce vendredi|mercredi prochain|before Thursday|(?:下周|尽快)/i
  )
  if (!match) return
  const [original, iso, hour, explicit, year, month, num] = match
  zone = explicit ?? zone
  const ambiguous: When = { original, zone, precision: 'ambiguous' }
  try {
    const day0 = zone ? day(anchor, zone) : undefined
    if (iso || month) {
      if (!iso && !year && !day0) return ambiguous
      const d = iso ?? (year ?? day0!.slice(0, 4)) + '-' + two(+month!) + '-' + two(+num!)
      if (add(d, 0) !== d) return ambiguous
      if (!hour) return { original, zone, localDate: d, precision: 'date' }
      if (!zone) return { ...ambiguous, localDate: d }
      const at = instant(d, hour.padStart(5, '0'), zone)
      return at === undefined
        ? { ...ambiguous, localDate: d }
        : { original, precision: 'instant', zone, localDate: d, at }
    }
    if (!zone || !day0) return ambiguous
    if (['今天', '明天', '后天'].includes(original))
      return dateOnly(add(day0, ['今天', '明天', '后天'].indexOf(original)), zone, original)
    const name = original.match(/周([一二三四五六日天])/)?.[1]
    const index = name
      ? Math.min('一二三四五六日天'.indexOf(name), 6)
      : /vendredi/.test(original)
        ? 4
        : /mercredi/.test(original)
          ? 2
          : /Thursday/.test(original)
            ? 3
            : -1
    if (index < 0) return ambiguous
    const weekday = (new Date(day0).getUTCDay() + 6) % 7
    const delta = index - weekday + (/下周|prochain/.test(original) ? 7 : 0)
    if (delta < 0 && !/本周|ce vendredi/.test(original)) return ambiguous
    const d = add(day0, delta)
    if (original.includes('中午')) {
      const at = instant(d, '12:00', zone)
      return at === undefined ? ambiguous : { original, precision: 'instant', at, localDate: d, zone }
    }
    return dateOnly(d, zone, original)
  } catch {
    return ambiguous
  }
}
export function reached(w: When | undefined, now: number, overdue = false) {
  if (!w || w.precision === 'ambiguous') return false
  if (w.at !== undefined) return w.at <= now
  const today = day(now, w.zone)
  return !!w.localDate && (w.localDate < today || (!overdue && today === w.localDate))
}
