import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tasks, base, day } from './task-store.mjs'
import { board, configure, preferences } from '../src/worker/tasks/board.ts'
import { setPolicy } from '../src/worker/ai/access.ts'
test('4.1b、4.4c/d C06、C07、C13 历史、无期限、已过期、已答复、变更与重复打开', async (t) => {
  const { db, receive, sent, calls } = tasks(t)
  const current = () => board(db, base + 3600000)
  await receive('500 pièces CIF Marseille，3 échantillons couleur', {
    subject: '报价',
    at: base - day * 6
  })
  await receive('USD 29 has been charged. No action required.')
  assert.equal(current().counts.pending, 0)
  assert.equal(current().counts.late, 0)
  await receive('请你提供 500 件报价', { subject: 'Re: 报价', inReplyTo: '<mail300@example.test>' })
  assert.equal(current().counts.pending, 1)
  assert.equal(board(db, base + day * 90).counts.late, 0)
  await receive('请你提供 500 件报价，2026-12-20 前', {
    subject: 'Re: 报价',
    inReplyTo: '<mail302@example.test>'
  })
  assert.equal(current().counts.late, 1)
  sent('500 件报价 €1000。')
  assert.equal(current().counts.late, 0)
  assert.equal(current().counts.pending, 0)
  assert.equal(current().sections.find((s) => s.name === '已自动完成').ids.length, 1)
  await receive('请你在 2026-12-22 前提交名单', { subject: '名单' })
  await receive('名单改为 2026-12-21 前', { subject: 'Re: 名单', inReplyTo: '<mail305@example.test>' })
  sent('我会提供资料。')
  const n = calls.length
  const b = current()
  assert.equal(b.counts.today, 1)
  assert.equal(b.counts.commitment, 1)
  assert.equal(b.counts.pending, 2)
  assert.equal(b.items.find((i) => i.title === '提交名单').change, '2026-12-22 → 2026-12-21')
  const ids = b.sections.flatMap((s) => s.ids)
  assert.equal(ids.length, new Set(ids).size)
  assert.deepEqual(current(), b)
  assert.equal(n, calls.length)
  setPolicy(db, 'gmail', { enabled: false })
  sent('我会修改图纸。')
  assert.equal(current().counts.commitment, 1)
  assert.ok(board(db, base, (a) => a === 'gmail').incomplete && current().disabled)
})
test('4.4b/d 到期按本地日历，换区不复制事项，手动确认和关闭自动完成', async (t) => {
  const { db, receive, sent } = tasks(t)
  await receive('请你在 12 月 21 日前提交名单。请确认收到 R4。')
  const at = Date.UTC(2026, 11, 21, 18)
  const set = (mode, zone) => configure(db, { ...preferences(db, 'gmail'), mode, zone })
  set('manual', 'Asia/Shanghai')
  sent('已收到 R4。')
  const digest = () => board(db, at)
  assert.equal(digest().counts.late, 1)
  assert.equal(digest().counts.review, 1)
  set('off', 'Europe/Paris')
  assert.equal(digest().counts.late, 0)
  assert.equal(digest().counts.pending, 2)
  assert.equal(digest().items.length, 2)
  set('simple', 'Asia/Shanghai')
  assert.equal(digest().items.filter((i) => i.automatic).length, 1)
})

test('4.1b、4.4d 首次历史回填已有答复，旧请求不转为今日待办或逾期', async (t) => {
  const { db, receive, sent } = tasks(t)
  await receive('500 pièces CIF Marseille，3 échantillons couleur', { at: base - day * 4 })
  sent('500 件报价 €1000。色卡下周寄出。', undefined, { at: base - day * 3 })
  const b = board(db, base)
  assert.equal(b.counts.pending, 0)
  assert.equal(b.counts.late, 0)
  assert.equal(b.sections.length, 0)
  assert.ok(b.items.every((v) => v.history))
})
