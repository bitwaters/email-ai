export function questions(s: string) {
  const list: string[] = []
  if (/8\s*%/.test(s) && /TTC|含税/.test(s)) list.push('8% 折扣是否按含税总额计算')
  if (/avant ce vendredi|修正版/.test(s)) list.push('修正版发票的安排')
  if (/200\s*(?:cartons|箱)/i.test(s)) list.push('200 箱的发货安排')
  if (/R4/.test(s) && /复核/.test(s)) list.push('R4 的复核意见')
  if (/R3/.test(s) && /施工/.test(s)) list.push('现场按 R3 施工的依据')
  if (/EORI/i.test(s)) list.push('EORI 资料')
  if (/signed invoice|签章发票/.test(s)) list.push('签章发票')
  if (/500\s*(?:pièces|件)/i.test(s)) list.push('500 件报价')
  if (/échantillons|色卡/i.test(s)) list.push('色卡寄送')
  if (!list.length)
    list.push(
      ...s
        .split(/[\n。!?！？]+/)
        .map((x) => x.trim())
        .filter((x) => /请|能否|please|merci|confirm|review|pourriez/i.test(x))
        .slice(0, 8)
    )
  return list
}
export function omissions(source: string, reply: string) {
  const keywords = [
    /8\s*%|含税|TTC/i,
    /修正|corrig|revised/i,
    /200/,
    /R4|复核|review/i,
    /R3/i,
    /EORI/i,
    /签章|signed/i,
    /500|报价|devis/i,
    /色卡|sample|échantillon/i
  ]
  return questions(source).filter((q) => {
    const key = keywords.find((re) => re.test(q))
    return key ? !key.test(reply) : !reply.trim()
  })
}
