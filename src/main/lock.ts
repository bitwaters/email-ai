import { app, dialog, ipcMain, powerMonitor, type BrowserWindow } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, writeFile, rename, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { fail } from '../shared/accounts'
import { z } from 'zod'

const modes = z.enum(['standard', 'privacy', 'high'])
const setting = z.strictObject({ mode: modes, proof: z.string().regex(/^[a-f0-9]{64}$/) })
const proof = (key: Buffer) => createHash('sha256').update(key).digest('hex')
export function screenLock(
  window: () => BrowserWindow | undefined,
  url: string,
  freeze: (high: boolean) => Promise<void>,
  editing: () => boolean
) {
  const path = join(app.getPath('userData'), 'screen-lock')
  let config: z.infer<typeof setting> = { mode: 'standard', proof: '0'.repeat(64) }
  if (existsSync(path))
    try {
      config = setting.parse(JSON.parse(readFileSync(path, 'utf8')))
    } catch {
      config = { mode: 'high', proof: '0'.repeat(64) }
    }
  let locked = config.mode !== 'standard'
  let generation = 0
  let pending = Promise.resolve()
  let prompting = false
  async function engage() {
    if (config.mode === 'standard') return
    generation++
    if (locked) return
    locked = true
    const win = window()
    const wasVisible = win?.isVisible()
    win?.hide()
    pending = freeze(config.mode === 'high')
    await pending
    if (win && !win.isDestroyed() && !editing()) {
      // Recreate the renderer with no mail data. All mail channels are denied.
      await win.loadURL(url)
      if (wasVisible && !win.isDestroyed()) win.show()
    }
  }
  async function unlock() {
    if (!locked || prompting) return
    prompting = true
    const at = generation
    try {
      await pending
      const chosen = await dialog.showOpenDialog({ title: '选择应用解锁文件', properties: ['openFile'] })
      const file = chosen.filePaths[0]
      if (chosen.canceled || !file || (await lstat(file)).size !== 32) return
      const bytes = await readFile(file)
      try {
        if (proof(bytes) !== config.proof || at !== generation) return
        locked = false
      } finally {
        bytes.fill(0)
      }
    } finally {
      prompting = false
    }
  }
  const reopen = async () => {
    const win = window()
    if (!win || win.isDestroyed()) return
    if (locked && editing()) await unlock()
    if (!locked || !editing()) {
      win.show()
      win.focus()
    }
  }
  powerMonitor.on('lock-screen', () => void engage().catch(() => {}))
  powerMonitor.on('unlock-screen', () => {
    if (locked && editing()) void reopen().catch(() => {})
  })
  ipcMain.handle('storage:lock', async (event, input) => {
    const win = window()
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== url
    )
      return fail('POLICY')
    const result = () => ({ ok: true, value: { locked, mode: config.mode } })
    try {
      if (input === 'status') return result()
      if (input === 'unlock') {
        await unlock()
        if (!locked && !editing())
          setImmediate(() => {
            if (!win.isDestroyed()) void win.loadURL(url)
          })
        return locked ? fail('LOCKED') : result()
      }
      if (locked) return fail('LOCKED')
      if (input === 'lock') {
        await engage()
        return result()
      }
      const mode = modes.parse(input)
      const at = generation
      const answer = await dialog.showMessageBox(win, {
        message: '更改本机锁定方式？',
        detail:
          mode === 'standard'
            ? '随系统账户自动解锁。'
            : '每次启动或锁屏后需单独选择应用解锁文件。请妥善保管，丢失后无法正常打开本机资料。',
        buttons: ['取消', '确定更改'],
        defaultId: 0,
        cancelId: 0
      })
      if (answer.response !== 1) return fail('CANCELLED')
      const key = randomBytes(32)
      try {
        if (mode !== 'standard') {
          const keyFile = await dialog.showSaveDialog(win, {
            title: '单独保存应用解锁文件',
            defaultPath: 'Relay-' + randomUUID() + '.relaylock'
          })
          if (keyFile.canceled || !keyFile.filePath) return fail('CANCELLED')
          await writeFile(keyFile.filePath, key, { flag: 'wx', mode: 0o600, flush: true })
        }
        const value = { mode, proof: proof(key) }
        const temp = path + '.' + randomUUID()
        await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
        if (locked || generation !== at) return fail('LOCKED')
        await rename(temp, path)
        config = value
        return result()
      } finally {
        key.fill(0)
      }
    } catch {
      return fail('LOCKED')
    }
  })
  return { locked: () => locked, engage, reopen }
}
