import { ipcMain, Tray, Menu, dialog, nativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'

import { pathToFileURL } from 'node:url'
import { verifyStorage } from './verify'
import { serveLocalMail } from './local-mail'
import { serveMessages } from './messages'

let mainWindow: BrowserWindow | undefined
const dev = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
const probe =
  app.commandLine.hasSwitch('relay-probe-worker') || app.commandLine.hasSwitch('relay-probe-sample')
const root =
  dev && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(dev)
    ? new URL(dev).href
    : pathToFileURL(join(__dirname, '../renderer/index.html')).href

const url = probe
  ? root + '?probe=sample'
  : app.commandLine.hasSwitch('relay-probe-body')
    ? root + '?probe=body'
    : root
let requestedExit = false
let unfinished = 0,
  asking = false
let tray: Tray | undefined
let lock: ReturnType<typeof serveLocalMail> | undefined
function reopen() {
  if (lock) {
    void lock.reopen().catch(() => {})
    return
  }
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.show()
  mainWindow.focus()
}
function toTray(win: BrowserWindow) {
  if (!tray) {
    const bitmap = Buffer.alloc(24 * 24 * 4)
    for (let y = 2; y < 22; y++)
      for (let x = 1; x < 23; x++) {
        const ink =
          ((y === 6 || y === 17) && x > 3 && x < 20) ||
          ([4, 19].includes(x) && y > 6 && y < 17) ||
          (y > 6 && y < 13 && Math.abs(x - 11.5) + y < 14.8 && Math.abs(x - 11.5) + y > 13)
        bitmap.set(ink ? [255, 255, 255, 255] : [193, 107, 9, 255], (y * 24 + x) * 4)
      }
    tray = new Tray(nativeImage.createFromBitmap(bitmap, { width: 24, height: 24 }))
    tray.setToolTip('往来 · Relay')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开往来', click: reopen },
        { label: '完全退出', click: () => app.quit() }
      ])
    )
    tray.on('click', reopen)
  }
  win.hide()
  void lock?.engage().catch(() => {})
}
app.on('before-quit', (event) => {
  if (unfinished > 0 && !requestedExit && mainWindow && !mainWindow.isDestroyed()) {
    event.preventDefault()
    if (asking) return
    asking = true
    reopen()
    void dialog
      .showMessageBox(mainWindow, {
        message: '还有 ' + unfinished + ' 项发件任务未完成',
        detail: '完全退出后保留任务。重启将要求复核，可能已提交的任务不会自动重发。',
        buttons: ['继续运行', '完全退出'],
        cancelId: 0,
        defaultId: 0
      })
      .then((answer) => {
        asking = false
        if (answer.response === 1) {
          requestedExit = true
          app.quit()
        }
      })
    return
  }
  requestedExit = true
})
app.on('will-quit', () => tray?.destroy())
function saveBeforeClose(win: BrowserWindow) {
  let editing = false,
    token: string | undefined
  const trusted = (e: Electron.IpcMainEvent) =>
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame === win.webContents.mainFrame &&
    e.senderFrame.url === url
  const state = (e: Electron.IpcMainEvent, active: boolean) => {
    if (trusted(e)) editing = active === true
  }
  const flushed = (e: Electron.IpcMainEvent, id: string, ok: boolean) => {
    if (!trusted(e) || !token || token !== id) return
    token = undefined
    if (ok !== true) {
      requestedExit = false
      return
    }
    editing = false
    if (requestedExit) app.quit()
    else win.close()
  }
  ipcMain.on('composer:editing', state)
  ipcMain.on('composer:flushed', flushed)
  win.on('close', (event) => {
    if (win.webContents.isCrashed()) return
    if (!editing) {
      if (!requestedExit && unfinished > 0) {
        event.preventDefault()
        toTray(win)
      }
      return
    }
    event.preventDefault()
    if (token) return
    const id = (token = randomUUID())
    win.webContents.send('composer:flush', id)
    setTimeout(() => {
      if (token === id) token = undefined
    }, 30000).unref()
  })
  win.once('closed', () => {
    ipcMain.off('composer:editing', state)
    ipcMain.off('composer:flushed', flushed)
  })
}
async function openWindow() {
  const window = new BrowserWindow({
    title: '往来 · Relay',
    backgroundColor: '#f6f5f4',
    width: 1240,
    height: 800,
    minWidth: 640,
    minHeight: 460,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      preload: join(__dirname, '../preload/index.js')
    }
  })
  mainWindow = window
  if (!probe) {
    saveBeforeClose(window)
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && (input.control || input.meta) && input.key.toLowerCase() === 'q') {
        event.preventDefault()
        app.quit()
      }
    })
  }
  window.once('closed', () => {
    mainWindow = undefined
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, done) => done(false))
  window.once('ready-to-show', () => window.show())
  await window.loadURL(url)
}

function launch() {
  openWindow().catch(() => {
    console.error('无法启动往来窗口')
    app.exit(1)
  })
}
app.whenReady().then(() => {
  if (app.commandLine.hasSwitch('relay-verify-storage')) return verifyStorage()
  if (probe) serveMessages(() => mainWindow, url)
  else
    lock = serveLocalMail(
      () => mainWindow,
      url,
      (count) => {
        unfinished = count
      }
    )
  launch()
})
app.on('activate', () => {
  if (!BrowserWindow.getAllWindows().length) launch()
  else reopen()
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
