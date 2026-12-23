import { dimensions } from './scope.ts'
import type { Range } from '../../shared/search.ts'
// Small bilingual feature encoder for offline adapter tests. No message IDs, answer lists or weights.
const lexicon = [
  /法国|french|france/,
  /海关|清关|customs|douane/,
  /快递|快运|express|dhl|courier/,
  /滞留|受阻|扣留|held|blocked/,
  /马赛|marseille/,
  /报价|询价|devis|quotation|quote/,
  /港口|码头|港|\bport\b/,
  /货运|运输|物流|freight|transport|shipping/,
  /地下室|地库|basement/,
  /图纸|施工图|drawing|blueprint/,
  /复核|审查|评审|review/,
  /施工|construction/,
  /泵站|水泵|pump/,
  /电机|motor/,
  /功率|power/,
  /额定|rated/,
  /振动|vibration/,
  /混凝土|concrete/,
  /强度|抗压|strength|compressive/,
  /报告|report/,
  /试验|测试|test/,
  /发票|invoice|facture/,
  /含税|ttc/,
  /折扣|折让|优惠|discount|remise/,
  /金额|montant|amount/,
  /尾款|余款|balance/,
  /付款|支付|payment|paid/,
  /预计|预期|expected/,
  /日期|何时|时间|date/,
  /隧道|tunnel/,
  /渗水|漏水|leak/,
  /维修|修复|repair/,
  /医院|hospital/,
  /护士|nurs/,
  /排班|值班|duty|roster/,
  /药品|用药|drug|medicine/,
  /召回|撤回|recall/,
  /考试|期末考|examination/,
  /延期|推迟|postpon/,
  /论文|稿件|manuscript|paper/,
  /同行|外审|peer/,
  /意见|comments/,
  /航班|班机|flight/,
  /取消|cancel|annulation/,
  /酒店|住宿|hotel|hôtel/,
  /预订|预定|booking|réservation|reservation/,
  /确认|回执|confirm|receipt/,
  /光伏|太阳能|solar/,
  /逆变器|变流器|inverter/,
  /故障|报警|fault|alarm/,
  /风机|风电|wind|turbine/,
  /叶片|blade/,
  /检修|维护|maintenance/,
  /仓库|warehouse/,
  /库存|inventory/,
  /盘点|清点|count/,
  /冷链|冷藏|cold chain/,
  /温度|超温|temperature/,
  /超限|超温|excursion/,
  /软件|software/,
  /发布|上线|release/,
  /回滚|回退|rollback/,
  /数据库|数据|database/,
  /备份|backup/,
  /恢复|还原|restor/,
  /演练|drill/,
  /合同|协议|contract/,
  /续签|续约|renewal/,
  /解除|终止|termination/,
  /法律|庭审|法院|court/,
  /庭审|听证|hearing/,
  /招聘|应聘|candidate/,
  /面试|面谈|interview/,
  /展会|展览|exhibition/,
  /摊位|展位|booth/,
  /布置|搭建|setup/,
  /卸货|装卸|unload/,
  /延误|延迟|delay/,
  /样品|色卡|échantillon|sample/,
  /颜色|couleur|color/,
  /交付|交货|delivery|livraison/,
  /承诺|promise|commit/,
  /提交|submit/,
  /安全|safety/,
  /采购|purchase/,
  /付款账户|bank account/,
  /招标|tender/,
  /质量|quality/,
  /会议|meeting/,
  /项目|project/,
  /验收|acceptance/,
  /保险|insurance/,
  /预算|budget/
]
export type Encoder = (model: Range['model'], text: string) => Float32Array
export const simulate: Encoder = (model, text) => {
  const v = new Float32Array(dimensions[model])
  const s = text.normalize('NFC').toLowerCase()
  lexicon.forEach((r, i) => {
    if (r.test(s)) v[i] = 1
  })
  for (const word of new Set(s.match(/[a-zéèêçà0-9-]{3,}|[\p{Script=Han}]/gu) ?? [])) {
    let n = 0
    for (const c of word) n = (Math.imul(n, 31) + c.codePointAt(0)!) >>> 0
    v[lexicon.length + (n % (v.length - lexicon.length))] = 0.12
  }
  const size = Math.hypot(...v)
  if (!size) v[v.length - 1] = 1
  else for (let i = 0; i < v.length; i++) v[i] = v[i]! / size
  return v
}
