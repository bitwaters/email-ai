import { z } from 'zod'
import { reference } from './messages.ts'

export const limits = {
  file: 50 * 1024 * 1024,
  total: 500 * 1024 * 1024,
  depth: 3,
  entries: 1000,
  preview: 1024 * 1024,
  timeout: 30000
}
export const reasons = {
  text: '可预览纯文本',
  save: '仅支持保存，未进行病毒扫描',
  unknown: '未检查',
  dangerous: '危险文件类型',
  disguised: '扩展名与内容不符',
  macro: '含宏或宏文档',
  archive: '压缩包无法安全检查',
  limit: '超过解析上限',
  interrupted: '预览中断，仅可保存',
  damaged: '完整性校验失败'
}
export type Finding = keyof typeof reasons
export const fileInput = z.strictObject({
  part: reference,
  action: z.enum(['preview', 'saveAs', 'download', 'keep', 'releaseCache'])
})
export const fileReply = z.strictObject({
  part: reference,
  messageId: z.string(),
  action: z.enum(['preview', 'saveAs']),
  bytes: z.instanceof(Uint8Array).refine((b) => b.byteLength <= limits.file),
  name: z.string().max(1024),
  finding: z.enum(Object.keys(reasons) as [Finding, ...Finding[]])
})
export const securityInput = z.union([
  z.strictObject({ action: z.enum(['report', 'falsePositive']), target: reference }),
  z.strictObject({ action: z.enum(['events', 'quarantine']) })
])
export const securityOutput = z.strictObject({
  state: z.string(),
  items: z.array(
    z.strictObject({ accountId: z.string(), id: z.string(), at: z.int(), kind: z.string() })
  )
})
