// Use local calendar boundaries, including DST transitions.
export function conditions(raw: string, today = new Date()) {
  const input = raw.trim()
  if (/^(最近|上次|前段时间|上旬|月底|这阵子)/.test(input)) return { warning: '请指定起止日期，再搜索' }
  const found =
    /^(去年|今年|上个月|本月|昨天|今天)?([^\s:"<>]+?)发来的?\s*(PDF|DOCX|XLSX|附件|邮件)?$/i.exec(input)
  if (!found) return {}
  const [, when, who, kind] = found
  const fields = ['from:' + who]
  if (when) {
    const date = (d: Date) =>
      [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, '0'),
        String(d.getDate()).padStart(2, '0')
      ].join('-')
    const y = today.getFullYear(),
      m = today.getMonth(),
      d = today.getDate()
    const a = when.endsWith('年')
      ? [y - Number(when === '去年'), 0, 1]
      : when.endsWith('月')
        ? [y, m - Number(when === '上个月'), 1]
        : [y, m, d - Number(when === '昨天')]
    const start = new Date(a[0]!, a[1]!, a[2]!)
    a[when.endsWith('年') ? 0 : when.endsWith('月') ? 1 : 2]!++
    fields.push('after:' + date(start), 'before:' + date(new Date(a[0]!, a[1]!, a[2]!)))
  }
  if (kind && kind !== '邮件')
    fields.push(kind === '附件' ? 'has:attachment' : 'filetype:' + kind.toLowerCase())
  return { suggestion: fields.join(' ') }
}
