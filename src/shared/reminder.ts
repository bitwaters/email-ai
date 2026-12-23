export function suggestedFollowup(body: string) {
  const text = body.split(/\n(?:>|On .+ wrote:|发件人[:：])/)[0] ?? ''
  return /请(?:问|确认|告知|提供|回复|反馈)|能否|期待.{0,6}回复|please (?:confirm|reply|advise)|merci de confirmer/i.test(
    text
  )
}
export function reminderDate(days: number, now = new Date()) {
  const d = new Date(now)
  d.setDate(d.getDate() + (days || 1))
  if (!days) while ([0, 6].includes(d.getDay())) d.setDate(d.getDate() + 1)
  d.setHours(9, 0, 0, 0)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

// Only prefill a single stated reply time with an explicit UTC offset. Other dates may refer to delivery.
export function agreedReminder(body: string, now = new Date()) {
  const text = body.split(/\n(?:>|On .+ wrote:|发件人[:：])/)[0] ?? ''
  const times = text.match(/\d{4}-\d{2}-\d{2}[T ]\d\d:\d\d(?:Z|[+-]\d\d:\d\d| UTC)/g)
  if (
    times?.length !== 1 ||
    !/按约|约定|as agreed/i.test(text) ||
    !/答复|回复|reply|respond/i.test(text)
  )
    return
  const value = times[0]!.replace(' UTC', 'Z').replace(' ', 'T')
  const date = new Date(value)
  if (
    !(date > now) ||
    new Date(value.slice(0, 16) + 'Z').toISOString().slice(0, 16) !== value.slice(0, 16)
  )
    return
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  return new Date(local).getTime() === date.getTime() ? local : undefined
}
