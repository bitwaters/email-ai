import { todoInputs, todoOutputs } from './tasks.ts'
import { languageInputs, languageOutputs } from './language.ts'
import { aiInputs, aiOutputs } from './ai.ts'
import { deliveryInputs, deliveryOutputs } from './delivery.ts'
import { writingInputs, writingOutputs } from './writing.ts'
import { inspection, removal, removeInput } from './removal.ts'
import { ruleEdit, ruleQuery, ruleState } from './categories.ts'
import { searchInputs, searchOutputs } from './search.ts'
import { changeInput, flagOutput, scope, run, job, syncState, listQuery, messageList } from './inbox.ts'
import { fileInput, securityInput, securityOutput } from './attachments.ts'
import { reference, detail } from './messages.ts'
import { z } from 'zod'
import type { Result } from '../../docs/v1.4/contracts/mail-api'

export const presets: { key: Provider['preset']; label: string; verification: string }[] = [
  { key: 'gmail', label: 'Gmail', verification: '模拟 OAuth' },
  { key: '163', label: '163 邮箱', verification: '模拟授权码' },
  { key: 'custom', label: '自定义', verification: 'IMAP / SMTP' }
]
const address = z.email().max(128).endsWith('@example.test')
const preset = z.enum(['gmail', '163', 'custom'])
const endpoint = z.strictObject({
  host: z.hostname().max(128).endsWith('.example.test'),
  port: z.int().min(1).max(65535),
  login: address,
  security: z.enum(['tls', 'starttls'])
})
export const profile = z.strictObject({
  version: z.literal(1),
  label: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\p{C}]+$/u),
  aliases: z.array(address).max(10),
  signature: z.string().max(2000)
})
export const settings = z.strictObject({
  version: z.literal(1),
  profile,
  imap: endpoint,
  smtp: endpoint,
  proxy: z.enum(['direct', 'system', 'custom', 'broken']).default('direct'),
  storage: z.enum(['economy', 'standard', 'full']),
  retention: z.enum(['sync', 'personal'])
})
const authorization = z.strictObject({ preset, address })
const provider = authorization.extend({
  provider: z.literal('imap_smtp'),
  settings,
  credentialHandle: z.uuid()
})
const account = z.strictObject({
  accountId: z.uuid(),
  label: z.string(),
  address,
  capabilities: z.array(z.string()),
  revision: z.int().positive(),
  state: z.string()
})
const channels = z.strictObject({ receive: z.string(), send: z.string(), warnings: z.array(z.string()) })
export const inputs = {
  ...aiInputs,
  ...languageInputs,
  ...todoInputs,
  'storage:drive': z.union([
    z.strictObject({ action: z.enum(['take', 'list', 'due']) }),
    z.strictObject({
      action: z.enum(['configure', 'migration']),
      hours: z.union([z.literal(1), z.literal(6), z.literal(24), z.literal(168)])
    }),
    z.strictObject({ action: z.literal('pin'), id: z.uuid(), value: z.boolean() })
  ]),
  'storage:recover': z.strictObject({
    scope: z.enum(['full', 'memory', 'attachments']),
    localId: z.uuid().optional()
  }),
  'storage:backups': z.undefined(),
  'storage:verify': z.strictObject({ id: z.uuid() }),
  'storage:backup': z.strictObject({ mode: z.literal('snapshot'), includeVectors: z.literal(false) }),
  ...deliveryInputs,
  ...writingInputs,
  'accounts:inspectRemoval': inspection,
  'accounts:remove': removeInput,
  'settings:get': ruleQuery,
  'settings:update': ruleEdit,
  ...searchInputs,
  'messages:change': changeInput,
  'messages:list': listQuery,
  'sync:status': scope,
  'sync:run': run,
  'messages:detail': reference,
  'messages:file': fileInput,
  'settings:security': securityInput,
  'accounts:list': z.void(),
  'accounts:presets': z.void(),
  'accounts:authorize': authorization,
  'accounts:test': z.union([
    provider,
    authorization.extend({
      provider: z.literal('imap_smtp'),
      settings: z.strictObject({
        version: z.literal(1),
        refreshAccountId: z.uuid(),
        reauthorization: z.uuid().optional(),
        revision: z.int().positive()
      })
    })
  ]),
  'accounts:folders': z.strictObject({ accountId: z.uuid() }),
  'accounts:save': provider
}
export const outputs = {
  ...aiOutputs,
  ...languageOutputs,
  ...todoOutputs,
  'storage:backups': z.array(
    z.strictObject({
      id: z.uuid(),
      at: z.int(),
      verified: z.boolean(),
      protected: z.boolean(),
      coverage: z.array(z.string())
    })
  ),
  'storage:drive': z.strictObject({
    hours: z.int(),
    points: z.array(
      z.strictObject({
        id: z.uuid(),
        at: z.int(),
        protected: z.boolean(),
        files: z.int(),
        omitted: z.int(),
        missing: z.int()
      })
    )
  }),
  'storage:recover': job,
  'storage:verify': job,
  'storage:backup': job,
  ...deliveryOutputs,
  ...writingOutputs,
  'accounts:inspectRemoval': removal,
  'accounts:remove': job,
  'settings:get': ruleState,
  'settings:update': ruleState.pick({ revision: true }),
  ...searchOutputs,
  'messages:change': flagOutput,
  'messages:list': messageList,
  'sync:status': z.array(syncState),
  'sync:run': job,
  'messages:detail': detail,
  'messages:file': z.strictObject({ jobId: z.uuid() }),
  'settings:security': securityOutput,
  'accounts:list': z.array(account),
  'accounts:presets': z.array(
    z.strictObject({ key: preset, label: z.string(), verification: z.string() })
  ),
  'accounts:authorize': z.strictObject({ credentialHandle: z.uuid() }),
  'accounts:test': channels,
  'accounts:folders': z.array(
    z.strictObject({
      accountId: z.uuid(),
      id: z.uuid(),
      name: z.string(),
      purpose: z.string().optional(),
      unread: z.int().nonnegative()
    })
  ),
  'accounts:save': account
}
export type Provider = z.infer<typeof provider>
export type Account = z.infer<typeof account>
export type Channel = keyof typeof inputs
export type Operation = { [K in Channel]: { kind: K; input: z.infer<(typeof inputs)[K]> } }[Channel]
export type Response = Result<z.infer<(typeof outputs)[Channel]>>
export const errors = {
  BUDGET: '已达到预算上限或账务待核，请核对用量',
  INPUT: '请检查姓名、模拟地址和服务器设置',
  POLICY: '此窗口无权执行该操作',
  AUTH: '模拟授权已过期，请重新测试连接',
  CONFLICT: '此邮箱已添加，请返回账户列表',
  LOCKED: '无法解锁本地资料，请解锁系统密钥环后重试',
  UNSUPPORTED: '无法预览，仅允许受控保存',
  CANCELLED: '已取消',
  STORAGE: '本地资料无法读写，原数据已保留',
  NEEDS_REVIEW: '本机清理未完成，重启后会继续核对',
  NETWORK: '邮箱离线，请恢复连接后重试',
  UNAVAILABLE: '后台连接已中断，请重新连接'
}
export function fail(code: keyof typeof errors): Response {
  return { ok: false, error: { code, reason: errors[code], correlationId: crypto.randomUUID() } }
}
