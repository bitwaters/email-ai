// Small reversible phrase set for the offline fixtures. Unknown phrases stay visible.
const corpus = [
  [
    '请确认发票 2026-0412 的 8 % 折扣是否按含税总额计算？',
    'Is the 8 % discount on invoice 2026-0412 based on the total including tax?',
    'Pouvez-vous confirmer la remise de 8 % sur le montant TTC de la facture n°2026-0412 ?'
  ],
  [
    '请在本周五前发送修正后的发票。',
    'Please send the corrected invoice before this Friday.',
    'Merci de transmettre la facture corrigée avant ce vendredi.'
  ],
  [
    '200 箱是否会在下周三发出？',
    'Will the 200 cartons ship next Wednesday?',
    'Les 200 cartons seront-ils expédiés mercredi prochain ?'
  ],
  ['林工，你好！', 'Hi Lin,', 'Bonjour Lin,'],
  [
    '请在周四前复核发布说明。部署窗口不变。',
    'Please review the release notes before Thursday. The deployment window is unchanged.',
    'Veuillez vérifier les notes de version avant jeudi. Le créneau de déploiement reste inchangé.'
  ],
  [
    '请在 48 小时内提供 EORI 和签章发票。仓储费每天 €35。',
    'Please provide your EORI and signed invoice within 48 hours. Storage charges are €35 per day.',
    'Veuillez fournir votre EORI et la facture signée sous 48 heures. Les frais de stockage sont de €35 par jour.'
  ],
  [
    '预计下周二送达。请确认收货。',
    'Delivery is expected next Tuesday. Please confirm receipt.',
    'La livraison est prévue mardi prochain. Merci de confirmer la réception.'
  ],
  [
    '已扣款 USD 29.00。无需操作。',
    'USD 29.00 has been charged. No action required.',
    'USD 29.00 ont été débités. Aucune action requise.'
  ],
  ['您好，', 'Hello,', 'Bonjour,', 'مرحباً'],
  ['谢谢。', 'Thanks,', 'Merci.', 'شكراً'],
  ['请确认收货。', 'Please confirm receipt.', 'Merci de confirmer la réception.'],
  ['发票编号', 'Invoice number', 'Numéro de facture'],
  ['含税总额', 'Total including tax', 'Montant TTC'],
  [
    '本次 R4 仅供复核，尚未获准施工。现场请继续按 R3 施工。',
    'R4 is for review only and is not approved for construction. Please continue construction according to R3.',
    'R4 est uniquement pour examen et non approuvée pour la construction. Poursuivez les travaux selon R3.'
  ],
  [
    'R4 仅供复核，尚未获准施工。',
    'R4 is for review only and is not approved for construction.',
    'R4 est uniquement pour examen et non approuvée pour la construction.'
  ],
  [
    '请在周五前反馈复核意见，谢谢。',
    'Please provide review comments before Friday. Thank you.',
    'Merci de fournir vos observations avant vendredi.'
  ],
  [
    '请继续按 R3 施工。',
    'Please continue construction according to R3.',
    'Veuillez poursuivre les travaux selon R3.'
  ],
  [
    '已收到 R4，周五前反馈复核意见。',
    'We received R4 and will provide review comments before Friday.',
    'Nous avons reçu R4 et répondrons avant vendredi.'
  ],
  ['来信已收到，谢谢。', 'Thank you for your message.', 'Merci pour votre message.'],
  ['已收到', 'Received', 'Bien reçu'],
  ['仅供复核', 'for review only', 'pour examen uniquement'],
  ['尚未获准施工', 'not approved for construction', 'non approuvée pour la construction'],
  ['继续按 R3 施工', 'continue construction according to R3', 'poursuivre les travaux selon R3'],
  ['请复核', 'Please review', 'Veuillez vérifier'],
  ['请核对', 'Please check', 'Veuillez vérifier'],
  ['周五前', 'before Friday', 'avant vendredi'],
  ['周四前', 'before Thursday', 'avant jeudi'],
  ['反馈复核意见', 'provide review comments', 'fournir les observations'],
  ['图纸', 'drawings', 'plans'],
  ['净高', 'clear height', 'hauteur libre'],
  ['设备', 'equipment', 'équipement'],
  ['箱', 'cartons', 'cartons'],
  ['件报价', 'piece quotation', 'pièces devis'],
  ['色卡', 'colour samples', 'échantillons couleur']
]
export function phrase(text: string, target?: string) {
  const k = ['zh-CN', 'en', 'fr', 'ar'].indexOf(target ?? '')
  if (k < 0) return text
  let out = text
  for (const line of corpus) {
    const replacement = line[k]
    if (!replacement) continue
    if (line.includes(text)) return replacement
    for (const word of new Set(line)) {
      if (word === replacement || !out.includes(word)) continue
      out = out.replaceAll(word, replacement)
    }
  }
  return out
}
