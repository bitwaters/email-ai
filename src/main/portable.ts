import {
  app,
  dialog,
  MessageChannelMain,
  safeStorage,
  utilityProcess,
  type BrowserWindow
} from 'electron'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, writeFile, realpath } from 'node:fs/promises'
import { join, dirname, sep } from 'node:path'
import { profileDirectory } from './vault'
import { waitForWindowsState } from './windows-state'
import { activate } from './profile'
import { fail, type Response } from '../shared/accounts'

export async function chooseTarget(win: BrowserWindow) {
  const folder = await dialog.showOpenDialog(win, {
    title: '选择备份目录，需支持文件锁、硬链接和原子改名',
    properties: ['openDirectory', 'createDirectory']
  })
  if (folder.canceled || !folder.filePaths[0]) return
  const dir = await realpath(folder.filePaths[0])
  const save = await dialog.showSaveDialog(win, {
    title: '在另一个目录单独保管恢复密钥。密钥丢失将无法恢复',
    defaultPath: 'Relay-' + randomUUID() + '.relaykey'
  })
  if (save.canceled || !save.filePath) return
  const parent = await realpath(dirname(save.filePath))
  if (parent === dir || parent.startsWith(dir + sep)) throw Error('SEPARATE')
  return { dir, key: save.filePath }
}
export async function recover(
  win: BrowserWindow,
  choice: { scope: 'full' | 'memory' | 'attachments'; localId?: string },
  allowed: () => boolean,
  signal: AbortSignal
): Promise<Response> {
  if (
    app.commandLine.hasSwitch('relay-deny-unlock') ||
    !(await safeStorage.isAsyncEncryptionAvailable()) ||
    (process.platform === 'linux' &&
      ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))
  )
    return fail('LOCKED')
  let dir: string | undefined, file: string | undefined
  if (!choice.localId) {
    const picked = await dialog.showOpenDialog(win, {
      title: '选择 Relay- 开头的备份或迁移目录',
      properties: ['openDirectory']
    })
    if (picked.canceled || !picked.filePaths[0]) return fail('CANCELLED')
    dir = picked.filePaths[0]
    const key = await dialog.showOpenDialog(win, {
      title: '选择单独保管的恢复密钥',
      properties: ['openFile']
    })
    if (key.canceled || !key.filePaths[0]) return fail('CANCELLED')
    file = key.filePaths[0]
  }
  if (signal.aborted || !allowed()) return fail('POLICY')
  const base = app.getPath('userData')
  if (process.platform === 'win32' && choice.scope === 'full') {
    try {
      await waitForWindowsState(base)
    } catch {
      return fail('LOCKED')
    }
    if (signal.aborted || !allowed()) return fail('POLICY')
  }
  const id = randomUUID()
  const target =
    choice.scope === 'full' ? { dir: join(base, id), key: randomBytes(32), fresh: false } : undefined
  let current: { dir: string; key: Buffer; fresh: boolean } | undefined
  try {
    const location = await profileDirectory()
    const { result } = await safeStorage.decryptStringAsync(
      await readFile(join(location, 'protected-key'))
    )
    if (!/^[a-f0-9]{64}$/.test(result)) throw Error('LOCKED')
    current = { dir: location, key: Buffer.from(result, 'hex'), fresh: false }
  } catch {
    if (choice.localId || !target) {
      target?.key.fill(0)
      return fail('LOCKED')
    }
  }
  if (signal.aborted || !allowed()) {
    current?.key.fill(0)
    target?.key.fill(0)
    return fail('POLICY')
  }
  const child = utilityProcess.fork(join(__dirname, 'worker.js'), [], { serviceName: 'Relay Restore' })
  const { port1, port2 } = new MessageChannelMain()
  const { promise, resolve } = Promise.withResolvers<Response>()
  const timer = setTimeout(() => resolve(fail('STORAGE')), 300000)
  const abort = () => {
    current?.key.fill(0)
    target?.key.fill(0)
    child.kill()
    resolve(fail('LOCKED'))
  }
  signal.addEventListener('abort', abort, { once: true })
  child.once('exit', () => resolve(fail('STORAGE')))
  child.once('spawn', () => {
    if (signal.aborted) return
    child.postMessage({ kind: 'portable' }, [port2])
    port1.postMessage({ ...choice, dir, file, current, target })
    current?.key.fill(0)
  })
  let approved = false
  port1.on('message', ({ data }) => {
    void (async () => {
      if (!allowed()) return resolve(fail('POLICY'))
      const s = data?.summary
      if (s?.points) {
        let index = 0
        for (;;) {
          const p = s.points[index]
          const next = index + 1 < s.points.length
          const result = await dialog.showMessageBox(win, {
            message: '选择恢复点',
            detail: new Date(p.at).toLocaleString() + ' · ' + p.files + ' 个文件',
            buttons: next ? ['取消', '选择此份', '查看更早一份'] : ['取消', '选择此份'],
            cancelId: 0,
            defaultId: 0
          })
          if (result.response === 1 && allowed()) {
            port1.postMessage(p.id)
            return
          }
          if (result.response !== 2 || !next) return resolve(fail('CANCELLED'))
          index++
        }
      }
      if (s?.planId) {
        const full = choice.scope === 'full'
        const detail = [
          new Date(s.snapshotAt).toLocaleString() +
            ' · ' +
            s.files +
            ' 个文件 · 省略缓存 ' +
            s.omittedCache +
            ' · 未下载 ' +
            s.missing,
          full
            ? '邮件、草稿版本、待办、记忆版本、分析结果各 ' +
              s.counts.join(' / ') +
              '。保留原目录，切换后离线阅读。重新授权前请复核投递与当期费用。'
            : choice.scope === 'memory'
              ? '新增 ' +
                s.added +
                ' 条本地待确认记忆，保留现有版本与限制，跳过冲突或受限项 ' +
                s.conflicts +
                ' 条。'
              : '仅修复当前资料引用的 ' + s.added + ' 个缺失或损坏的文件。'
        ].join('\n')
        const answer = await dialog.showMessageBox(win, {
          type: 'warning',
          message: full ? '切换至已校验的恢复副本？' : '确认单项恢复？',
          detail,
          buttons: ['取消', '确认恢复'],
          defaultId: 0,
          cancelId: 0
        })
        if (answer.response !== 1 || !allowed()) return resolve(fail('CANCELLED'))
        approved = true
        port1.postMessage(s.planId)
        return
      }
      if (!data?.jobId || !approved) return resolve(fail('STORAGE'))
      resolve({ ok: true, value: { jobId: data.jobId } })
    })().catch(() => resolve(fail('STORAGE')))
  })
  port1.start()
  try {
    const response = await promise
    if (response.ok && target) {
      const wrapped = await safeStorage.encryptStringAsync(target.key.toString('hex'))
      await writeFile(join(target.dir, 'protected-key'), wrapped, {
        flag: 'wx',
        mode: 0o600,
        flush: true
      })
      if (signal.aborted || !allowed()) return fail('POLICY')
      await activate(base, id)
    }
    return response
  } finally {
    signal.removeEventListener('abort', abort)
    clearTimeout(timer)
    port1.close()
    child.kill()
    target?.key.fill(0)
    current?.key.fill(0)
  }
}
