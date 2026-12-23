import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secureLaunch } from './secure-launch.mjs'
// Native movement keys differ on macOS. Home and End scroll there without moving the caret.
export const editorKeys = process.platform === 'darwin'
  ? { start: 'Meta+ArrowUp', end: 'Meta+ArrowDown', lineEnd: 'Meta+ArrowRight' }
  : { start: 'Control+Home', end: 'Control+End', lineEnd: 'End' }

export async function writeApp(t, ...options) {
  const profile = await mkdtemp(join(tmpdir(), 'relay-write-'))
  let app = await secureLaunch(profile, ...options)
  t.after(async () => {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  })
  const click = (name) => app.page.getByRole('button', { name, exact: true }).click()
  for (const n of ['测试收发连接', '下一步', '跳过 AI 并完成']) await click(n)
  await app.page.getByRole('button', { name: /^全部邮箱/ }).click()
  await app.page.locator('.letter').nth(8).waitFor()
  await app.page
    .frameLocator('iframe[title="邮件正文"]')
    .getByText(/现场请继续按 R3/)
    .waitFor()
  return {
    get inspector() {
      return app.inspector
    },
    get page() {
      return app.page
    },
    click,
    profile,
    async restart(force = false) {
      if (force) await app.crash()
      else await app.close()
      app = await secureLaunch(profile, ...options)
      await app.page.locator('.letter').first().waitFor()
      return app.page
    }
  }
}
