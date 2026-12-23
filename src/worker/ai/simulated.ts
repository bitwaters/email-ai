import { dailyFixture } from './brief.ts'
import { omissions } from '../../shared/intent.ts'
import { phrase } from './phrases.ts'
import { setTimeout as wait } from 'node:timers/promises'
import type { Invoke, Payload } from './gateway.ts'

// Deterministic, offline fixtures. No hidden conversation state or external provider.
export function simulate(id: string, input: Payload) {
  if (input.task === 'analysis') return dailyFixture(input)
  const { blocks, operation, instruction } = input
  if (['translation', 'backtranslation'].includes(input.task))
    return {
      kind: 'translation',
      pairs: blocks.map(({ blockId, text }) => ({ blockId, translated: phrase(text, input.target) }))
    }
  const changes = blocks.map(({ blockId, text }, i) => {
    const writing = ['compose', 'pointReply', 'reply', 'revise'].includes(operation ?? '')
    const seed = (i === 0 && writing ? instruction : '')?.trim() || text || '来信已收到，谢谢。'
    let value = seed
    if (operation === 'polish') {
      value = seed
        .trim()
        .replace(/(?:麻烦你|帮我|麻烦|请你)/g, '请')
        .replace(/([。！])\1+/g, '$1')
      if (/[\u3400-\u9fff]/.test(value) && !/[。？！：；，]$/.test(value)) value += '。'
      if (/^[a-z]/.test(value)) value = value[0]!.toUpperCase() + value.slice(1)
    } else if (writing && (i === 0 || operation === 'revise')) {
      const body = seed
        .split('\n')
        .filter((s) => !/^#|^内部[:：]/.test(s))
        .map((s) => s.replace(/^[•*-]\s*/, '').trim())
        .filter(Boolean)
        .map((s) => phrase(s, input.target))
        .join(' ')
      if (operation === 'revise' || input.tone === 'faithful') value = body
      else {
        const intro =
          input.target === 'en'
            ? id === 'device-b'
              ? 'Hello,'
              : 'Dear colleague,'
            : input.target === 'fr'
              ? 'Bonjour,'
              : id === 'device-b'
                ? '您好！'
                : '您好，'
        value = intro + ' ' + body
      }
    }
    if (operation === 'polish' && i === 0 && instruction) {
      if (instruction.includes('只确认收到')) value = '来信已收到，谢谢。'
      else if (instruction.includes('承诺周五反馈')) value += ' 我会在周五反馈。'
    }
    // Only recognized preferences can affect a simulated completion.
    if (input.target === 'zh-CN' && operation !== 'proofread') {
      const approved = input.memory
        ?.filter((m) => m.category === 'term')
        .map((m) => /^RFI\s*(?:统一)?(?:译作|译为)\s*([^，。；\n]{1,30})$/i.exec(m.text)?.[1])
        .filter(Boolean)
      if (approved?.length === 1) value = value.replace(/\bRFI\b/g, () => approved[0]!)
    }
    return { blockId, text: value }
  })
  const missing = omissions(input.context?.join('\n') ?? '', changes.map((v) => v.text).join('\n'))
  return { kind: 'writing', changes, missing, differences: [] }
}
export const simulated: Invoke = async (id, input, signal) => {
  await wait(input.operation || input.task === 'backtranslation' ? 450 : 50, undefined, { signal })
  const candidate = simulate(id, input)
  return {
    candidate,
    usage: { input: JSON.stringify(input).length, output: JSON.stringify(candidate).length }
  }
}
