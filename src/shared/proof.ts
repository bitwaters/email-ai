// Preserve signed values, decimals, leading zeroes, version IDs and unit associations.
export function facts(s: string) {
  const tokens =
    s.match(
      /[A-Z]{1,12}(?:-[A-Z\d]+)*-\d+(?:-[A-Z\d]+)*|[A-Z]+\d+(?:-[A-Z\d]+)*|(?:USD|CNY|EUR|[$€¥])?\s*[+−-]?\d+(?:[.,:\/-]\d+)*(?:\s*(?:%|％|kW|MW|mm|cm|m²|kg|m\b|箱|cartons?|件|pièces?|pieces?|小时|hours?|heures?|欧元|EUR|USD|CNY|元))?/giu
    ) ?? []
  return tokens
    .map((x) =>
      x
        .replace(/\s/g, '')
        .replace('％', '%')
        .replace(/cartons?/i, '箱')
        .replace(/pièces?|pieces?/i, '件')
        .replace(/hours?|heures?/i, '小时')
        .replace('−', '-')
    )
    .sort()
}
export function compare(a: string, b: string) {
  const risks: string[] = []
  const before = facts(a),
    after = facts(b)
  if (before.join('|') !== after.join('|'))
    risks.push('核对编号、数量、金额与单位（' + before.join('、') + ' → ' + after.join('、') + '）')
  const responsible = (v: string) =>
    v.match(
      /(?:[\p{Script=Han}]{1,4}(?:工|经理|先生|女士)|[A-Z][a-z]+)\s*(?=负责|承诺|将于|is responsible|will provide)/gu
    ) ?? []
  if (responsible(a).join('|') !== responsible(b).join('|')) risks.push('核对责任人姓名')
  const dates = (v: string) => v.match(/(?:UTC|GMT)[+-]?\d{1,2}|[+-]\d\d:\d\d|\d+年\d+月\d+日/gi) ?? []
  if (dates(a).join('|') !== dates(b).join('|')) risks.push('核对日期、时区')
  const tests: [RegExp, string][] = [
    [/尚未|未获|未批|不批准|不得|不能|不允许|not\b|never|non approuv|ne .+ pas/i, '否定或审批状态'],
    [/已批准|已获批|正式获批|(?:is|was|has been) approved/i, '批准结论'],
    [/保证|承诺|guarantee|promise|will definitely|garanti/i, '承诺强度'],
    [/待.{0,15}确认|如果|确认后|前提|pending|subject to|provided that/i, '执行条件'],
    [/预计|估计|expected|estimated|prévu/i, '预计时间'],
    [/(?<!不|未)含税|\bTTC\b|including tax|tax.inclusive/i, '含税口径'],
    [/不含税|未含税|税前|hors taxes|\bHT\b|excluding tax|before tax|tax.exclusive/i, '不含税口径'],
    [/最低订购|起订|minimum order|\bMOQ\b/i, '新增订购条件'],
    [/负责|责任|responsible|in charge|responsable/i, '责任人'],
    [/(?:周|星期)一|Monday|lundi/i, '周一期限'],
    [/(?:周|星期)二|Tuesday|mardi/i, '周二期限'],
    [/(?:周|星期)三|Wednesday|mercredi/i, '周三期限'],
    [/(?:周|星期)四|Thursday|jeudi/i, '周四期限'],
    [/(?:周|星期)五|Friday|vendredi/i, '周五期限'],
    [/(?:周|星期)六|Saturday|samedi/i, '周六期限'],
    [/(?:周|星期)[日天]|Sunday|dimanche/i, '周日期限'],
    [/下周|下星期|next (?:week|\w+day)|prochain/i, '下周期限'],
    [/前|before|avant/i, '截止条件']
  ]
  for (const [re, label] of tests) if (re.test(a) !== re.test(b)) risks.push('核对' + label)
  if (/\b\d{1,2}\/\d{1,2}\b|下周|明天|next (?:week|Wednesday)|mercredi prochain/i.test(a))
    risks.push('核对相对日期或日月顺序，依据原句「' + a.slice(0, 140) + '」')
  return [...new Set(risks)].map((v) => v.slice(0, 300))
}
export const fixed = (s: string) => s.match(/\/(?:bank|vat)\b|https?:\/\/[^\s<>]+/gi) ?? []
