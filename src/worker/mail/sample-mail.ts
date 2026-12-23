import { pdf } from './sample-pdf.ts'
import type { MailRecord } from './identity.ts'
import { decoded } from './identity.ts'
import type { ImapSource } from './sync.ts'
import { SyncFault } from './sync.ts'

// Isolated provider for the simulated profile. All dates are anchored to the
// account creation time so a restart does not change the identity of any mail.
export type SimAccount = {
  id: string
  address: string
  provider: string
  created_at: number
  disconnected: number
  storage: string
  retention: string
}
export type SimFolder = { id: string; name: string; purpose: string | null }
export type Letter = { uid: number; mail: MailRecord; files: Record<string, Buffer> }
const day = 86400000
export function sampleMail(account: SimAccount) {
  const gmail = account.provider === 'gmail'
  const address = account.address
  const make = (
    uid: number,
    age: number,
    name: string,
    from: string,
    title: string,
    paragraphs: string[],
    options: {
      starred?: boolean
      seen?: boolean
      replyTo?: string
      file?: string
      content?: string | Buffer
    } = {}
  ): Letter => {
    const at = account.created_at - Math.round(age * day)
    const files: Record<string, Buffer> = {}
    if (options.file) files['1'] = Buffer.from(options.content ?? paragraphs.join('\n'))
    const text = paragraphs.join('\n\n')
    const html = paragraphs.map((p) => '<p>' + p + '</p>').join('')
    const mail = decoded.parse({
      ...(gmail ? { gmailId: String(710000 + uid) } : {}),
      messageIds: ['<sample.' + uid + '@example.test>'],
      subject: title,
      from: from + '@example.test',
      fromName: name,
      to: [address],
      sentAt: at,
      receivedAt: at,
      size: Buffer.byteLength(text),
      text,
      html,
      seen: options.seen ?? false,
      starred: options.starred ?? false,
      replyTo: options.replyTo,
      version: '1',
      parts: options.file
        ? [
            {
              partId: '1',
              filename: options.file,
              mime: options.file.endsWith('.pdf') ? 'application/pdf' : 'text/plain',
              size: files['1']!.length
            }
          ]
        : []
    })
    return { uid, mail, files }
  }
  const inbox = gmail
    ? [
        make(
          9,
          0.004,
          '陈工',
          'design',
          'B2 地下室图纸复核 · R4',
          [
            '林工，你好！',
            'B2 地下室的 R4 版图纸已整理好，请重点复核机电管线与结构梁交叉处的净高。',
            '本次 R4 仅供复核，尚未获准施工。现场请继续按 R3 施工。',
            '请在周五前反馈复核意见，谢谢。',
            '陈工　｜　设计院'
          ],
          {
            file: 'B2 复核要点.txt',
            content:
              '区域　B2 地下室\n图纸编号　MEP-B2-R03\n净高　2.40 m\n设备功率　15 kW\nR4 仅供复核。'
          }
        ),
        make(
          8,
          0.03,
          '沈宁',
          'research',
          '访谈纪要和下周安排',
          ['两场访谈的纪要已整理好。', '请核对下周三的访谈名单并补充缺席人员的时间。'],
          { starred: true }
        ),
        make(7, 0.09, 'Alex Morgan', 'qa', 'Release notes for review', [
          'Hi Lin,',
          'Please review the release notes before Thursday. The deployment window is unchanged.',
          'Thanks,',
          'Alex'
        ]),
        make(
          6,
          0.17,
          '行政部',
          'admin',
          '周五培训教室调整通知',
          ['本周培训地点调整至三楼 302，时间不变。请各部门知悉。'],
          { seen: true }
        ),
        make(
          5,
          1.01,
          'DHL 通知',
          'shipping',
          'Customs documents · AWB 8829104',
          [
            'Please provide your EORI and signed invoice within 48 hours. Storage charges are €35 per day.'
          ],
          { replyTo: 'different@example.test', seen: true }
        ),
        make(4, 3, '顾言', 'studio', '工作室开放日 · 方案确认', ['请核对第二版海报和入口导视安排。'], {
          seen: true
        }),
        make(3, 13, '林浩', 'packing', '加厚纸箱打样已完成', ['加厚纸箱打样已完成，抄送知悉。'], {
          seen: true
        }),
        make(2, 45, '周工', 'site', '第一批材料进场记录', ['清点完成，共 200 箱。'], { seen: true }),
        make(1, 124, '资料室', 'archive', '归档清单 · 一季度', ['一季度资料已归档，详见附件。'], {
          seen: true,
          file: '归档清单.txt'
        })
      ]
    : [
        make(
          7,
          0.01,
          '王敏',
          'wang',
          '发票核对与报销进度',
          ['林工，你好！', '请核对 412 号发票和 INV-2026-0412 的金额是否一致。', '王敏'],
          { file: '发票登记.txt', content: 'INV-2026-0412　200 箱' }
        ),
        make(6, 0.053, '刘工', 'site', '二期进度确认', ['现场测量已完成，钢筋进场时间待确认。']),
        make(5, 0.12, '采购组', 'sourcing', '二期进度确认', ['请检查采购订单的交付条件。'], {
          seen: true
        }),
        make(4, 1, '财务通知', 'payment', '收款资料更新', ['请更换银行账户后再付款。'], {
          replyTo: 'other@example.test'
        }),
        make(
          3,
          5,
          'Claire Dubois',
          'logistics',
          'Calendrier de livraison',
          ['Bonjour,', 'La livraison est prévue mardi prochain. Merci de confirmer la réception.'],
          { seen: true }
        ),
        make(2, 35, '杨工', 'inspection', '材料复验记录', ['检验完成，等待归档。'], { seen: true }),
        make(1, 95, '培训组', 'training', '上季度课程回顾', ['课程记录已整理。'], { seen: true })
      ]
  if (address === 'today@example.test') {
    const due = new Date(account.created_at).toLocaleDateString('sv-SE')
    inbox.unshift(
      make(15, 0, '王敏', 'wang', '尾款 · 核实预计付款日期', ['请联系客户确认预计付款日期。']),
      make(14, 0, '周宁', 'platform', '研发评审 · 发布计划', [
        '请在 ' + due + ' 前评审。周五上线计划。'
      ]),
      make(13, 0, '行政部', 'admin', '周会名单', ['请你在 ' + due + ' 前提交名单。']),
      make(12, 0, 'Claire Dubois', 'claire', 'Demande de prix · Marseille', [
        '500 pièces CIF Marseille',
        '3 échantillons couleur'
      ]),
      make(11, 0, 'Jean-Pierre Moreau', 'moreau', 'Facture n°2026-0412 · remise et livraison', [
        'Pouvez-vous confirmer la remise de 8 % sur le montant TTC de la facture n°2026-0412 ?',
        'Merci de transmettre la facture corrigée avant ce vendredi.',
        'Les 200 cartons seront-ils expédiés mercredi prochain ?'
      ]),
      make(
        10,
        0,
        'Stripe',
        'receipt',
        'Your receipt',
        ['USD 29.00 has been charged. No action required.'],
        { seen: true }
      )
    )
  }
  if (address === 'cases@example.test') {
    inbox.unshift(
      make(11, 0.001, 'Jean-Pierre Moreau', 'moreau', 'Facture n°2026-0412 · remise et livraison', [
        'Bonjour,',
        'Pouvez-vous confirmer la remise de 8 % sur le montant TTC de la facture n°2026-0412 ?',
        'Merci de transmettre la facture corrigée avant ce vendredi.',
        'Les 200 cartons seront-ils expédiés mercredi prochain ?',
        '谢谢。'
      ]),
      make(
        10,
        0.002,
        'Stripe',
        'receipt',
        'Your receipt',
        ['USD 29.00 has been charged. No action required.'],
        { seen: true }
      )
    )
  }
  if (address === 'search@example.test') {
    inbox.unshift(
      make(16, 0.3, '质检组', 'qa', '现场抽检 · 记录', ['请查收附件中的设备检测记录。'], {
        file: '现场抽检.pdf',
        content: pdf('Pump station test QP-112 at 18 kW')
      }),
      make(15, 0, '设计院', 'design', 'B2 地下室图纸 · R5', ['B2 的 R5 请查收。']),
      make(14, 0.1, 'Claire Dubois', 'claire', 'Devis · Marseille', [
        'Devis demandé pour 500 pièces CIF Marseille, livraison par mer.'
      ]),
      make(13, 0.15, 'DHL 通知', 'shipping', 'AWB 8829104', [
        'Shipment held by French customs. Please provide EORI and signed invoice.'
      ])
    )
  }
  const sent = make(30, 2, '林一', 'self', 'Re: 现场记录', ['已收到记录，谢谢。'], { seen: true })
  sent.mail.from = address
  sent.mail.to = ['site@example.test']
  if (address === 'today@example.test' || address === 'search@example.test') {
    sent.mail.receivedAt = account.created_at
    sent.mail.sentAt = account.created_at
    sent.mail.subject = 'Re: B2 复核意见'
    sent.mail.text = '已收到 R4，周五前反馈复核意见。'
    sent.mail.html = '<p>' + sent.mail.text + '</p>'
    sent.mail.size = Buffer.byteLength(sent.mail.text)
    sent.mail.to = ['design@example.test']
  }
  return new Map<string, Letter[]>([
    ['inbox', inbox],
    ['sent', [sent]],
    ['项目资料', gmail ? [{ ...inbox[0]!, uid: 70 }] : []]
  ])
}
export function simulatedSource(
  records: Letter[],
  options: { fail?: number; auth?: boolean; offline?: boolean } = {}
): ImapSource {
  const generation = '1'
  return {
    async examine() {
      if (options.auth) throw new SyncFault('AUTH')
      if (options.offline) throw new SyncFault('NETWORK')
      return { uidValidity: generation, features: [] }
    },
    async list({ afterUid }) {
      return {
        generation,
        complete: true,
        uids: records.map((r) => r.uid).filter((id) => id > afterUid)
      }
    },
    async peek(ids) {
      return {
        generation,
        items: records
          .filter((r) => ids.includes(r.uid))
          .map((r) => ({ remoteId: String(r.uid), data: r.uid === options.fail ? null : r.mail }))
      }
    }
  }
}

// The synthetic source supplies its own RFC 5322 representation. Never
// reconstruct a production original from sanitized display content.
export function sampleOriginal(row: Letter) {
  const { mail: m } = row
  const base64 = (b: Buffer) =>
    b
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? ''
  const boundary = 'relay-sample'
  const raw = [
    'From: ' + m.from,
    'To: ' + m.to.join(', '),
    'Message-ID: ' + m.messageIds[0],
    'Date: ' + new Date(m.sentAt ?? m.receivedAt).toUTCString(),
    'Subject: =?UTF-8?B?' + Buffer.from(m.subject).toString('base64') + '?=',
    ...(m.replyTo ? ['Reply-To: ' + m.replyTo] : []),
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    '',
    '--' + boundary,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(Buffer.from(m.html ?? m.text))
  ]
  for (const part of m.parts) {
    const data = row.files[part.partId]
    if (!data || data.length !== part.size) throw Error('UNAVAILABLE')
    raw.push(
      '--' + boundary,
      'Content-Type: ' + part.mime,
      "Content-Disposition: attachment; filename*=UTF-8''" + encodeURIComponent(part.filename),
      'Content-Transfer-Encoding: base64',
      '',
      base64(data)
    )
  }
  return Buffer.from([...raw, '--' + boundary + '--', ''].join('\r\n'))
}
