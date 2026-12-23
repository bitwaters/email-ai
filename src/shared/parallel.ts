export type Line = { blockId: string; original: string; translated: string; lang: string }
export function languageOf(s: string, previous = 'und'): string {
  if (/\p{Script=Han}/u.test(s)) return 'zh-CN'
  if (/[\u0600-\u06ff]/.test(s)) return 'ar'
  if (
    /[àâçéèêëîôûùœ]|\b(bonjour|merci|la|le|les|avant|cartons|facture|remise|livraison|pour|sur|nous|confirmer|prochain|veuillez|vendredi)\b/i.test(
      s
    )
  )
    return 'fr'
  if (/\b[a-z]{2,}\b/i.test(s)) return 'en'
  return previous
}
const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\u00a0', '&nbsp;')
// Input HTML has already passed the mail sandbox sanitizer. Only replace exact
// text nodes, never attributes, links or structure. Unaligned runs stay intact.
export function parallel(html: string, lines: Line[], mode: 'translation' | 'both' | 'side') {
  const byText = new Map(lines.map((l) => [escape(l.original), l]))
  return html.replace(/(<[^>]+>)|[^<>\r\n]+/g, (raw, tag) => {
    if (tag) return raw
    const row = byText.get(raw.trim())
    if (!row || row.original === row.translated) return raw
    const next = '<span dir="auto" class="translated">' + escape(row.translated) + '</span>'
    if (mode === 'translation') return next
    return '<span class="' + mode + '"><span dir="auto">' + raw + '</span>' + next + '</span>'
  })
}
