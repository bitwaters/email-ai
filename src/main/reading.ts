import { parallel, type Line } from '../shared/parallel'
import { writeFile } from 'node:fs/promises'
import { fileInput, fileReply, limits, reasons } from '../shared/attachments'
import type { Response as MailResponse } from '../shared/accounts'
import { app, dialog, ipcMain, protocol, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { confirmLink, destination, openLink, rendered, type Rendered } from '../shared/reading'
import { reference, type Ref } from '../shared/messages'
import { fail } from '../shared/accounts'

protocol.registerSchemesAsPrivileged([
  { scheme: 'relay-view', privileges: { standard: true, secure: true } }
])
const csp =
  "default-src 'none'; sandbox; img-src relay-view:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; script-src 'none'; connect-src 'none'"
const css =
  'body{margin:0;color:#31302e;font:16px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}blockquote{border-left:3px solid #e6e6e6;margin:12px 0;padding:0 16px}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 8px}'

// Only the currently displayed, validated message owns a protocol lease.
// Neither raw HTML, local file paths nor attachment bytes cross preload.
export function serveReading(trusted: () => BrowserWindow | undefined, url: string) {
  let variants: Line[] = []
  let active: Rendered | undefined
  let preview: { id: string; bytes: Uint8Array } | undefined
  let expires = 0
  let current: { ticket: string; ref: Ref } | undefined
  let approval: { id: string; link: string; until: number } | undefined
  const clear = () => {
    const win = trusted()
    if (
      active &&
      win &&
      !win.isDestroyed() &&
      !win.webContents.isDestroyed() &&
      win.webContents.getURL() === url
    )
      win.webContents.send('message:retired', active.detail.renderTicket)
    approval = undefined
    preview = undefined
    variants = []
    active = undefined
    expires = 0
    current = undefined
  }
  app.on('browser-window-created', (_event, win) => {
    win.webContents.once('destroyed', () => {
      if (!trusted() || trusted() === win) clear()
    })
    win.webContents.on('did-start-navigation', (details) => {
      if (trusted() === win && details.isMainFrame) clear()
    })
  })
  const valid = () => {
    const win = trusted()
    if (!win || win.isDestroyed() || win.webContents.getURL() !== url || Date.now() >= expires)
      return undefined
    return active
  }
  protocol.handle('relay-view', (request) => {
    const item = valid()
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': csp
    }
    const unavailable = () => new Response(null, { status: 403, headers })
    if (!item || request.method !== 'GET') return unavailable()
    const root = 'relay-view://mail/' + item.detail.renderTicket + '/'
    const variant = request.url.slice(root.length).split('?')[0]
    const translated =
      request.url.startsWith(root) &&
      variants.length &&
      (variant === 'translation' || variant === 'both' || variant === 'side')
    if (request.url === root + 'body' || translated)
      return new Response(
        '<!doctype html><meta charset="utf-8"><style>' +
          css +
          '.both,.side{display:grid;gap:.35em}.side{grid-template-columns:1fr 1fr;gap:1em}.translated{color:#18568b}td .side,th .side{display:block}td .translated,th .translated{display:block}</style><body>' +
          (translated ? parallel(item.html, variants, variant) : item.html) +
          '</body>',
        { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } }
      )
    if (preview && request.url === root + 'preview/' + preview.id) {
      return new Response(Uint8Array.from(preview.bytes), {
        headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }
      })
    }
    const part = item.parts.find((p) => root + p.id === request.url)
    if (!part) return unavailable()
    return new Response(Uint8Array.from(part.bytes), {
      headers: { ...headers, 'Content-Type': part.mime }
    })
  })
  function authorized(event: Electron.IpcMainInvokeEvent) {
    const win = trusted()
    return win &&
      !win.isDestroyed() &&
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame &&
      event.senderFrame.url === url
      ? win
      : undefined
  }
  ipcMain.handle('reading:confirm', async (event, input) => {
    const win = authorized(event)
    const item = valid()
    if (!win || !item) return fail('POLICY')
    const parsed = confirmLink.safeParse(input)
    if (!parsed.success) return fail('INPUT')
    const { accountId, revision, target: linkId } = parsed.data
    if (accountId !== item.detail.accountId || revision !== item.detail.revision) return fail('POLICY')
    const target = destination(item.links.find((link) => link.id === linkId)?.url ?? '')
    if (!target) return fail('POLICY')
    approval = undefined
    const choice = await dialog.showMessageBox(win, {
      type: 'question',
      message: '在浏览器中打开 ' + target.hostname + '？',
      detail: target.href,
      buttons: ['取消', '打开链接'],
      defaultId: 0,
      cancelId: 0
    })
    if (choice.response !== 1 || valid() !== item)
      return {
        ok: false,
        error: { code: 'CANCELLED', reason: '未打开链接', correlationId: randomUUID() }
      }
    const id = randomUUID()
    approval = { id, link: linkId, until: Date.now() + 30000 }
    return { ok: true, value: { approvalId: id } }
  })
  ipcMain.handle('messages:link', async (event, input) => {
    const item = valid()
    if (!authorized(event) || !item) return fail('POLICY')
    const parsed = openLink.safeParse(input)
    if (!parsed.success) return fail('INPUT')
    const { message, linkId, approvalId } = parsed.data
    if (
      message.accountId !== item.detail.accountId ||
      message.id !== item.detail.id ||
      message.revision !== item.detail.revision
    )
      return fail('POLICY')
    if (
      !approval ||
      approval.id !== approvalId ||
      approval.link !== linkId ||
      approval.until <= Date.now()
    )
      return fail('POLICY')
    approval = undefined
    const target = destination(item.links.find((link) => link.id === linkId)?.url ?? '')
    if (!target || app.commandLine.hasSwitch('relay-probe-body')) return fail('POLICY')
    try {
      await shell.openExternal(target.href)
      return { ok: true, value: undefined }
    } catch {
      return fail('UNAVAILABLE')
    }
  })
  function ownsFile(raw: unknown) {
    const input = fileInput.safeParse(raw)
    return (
      input.success &&
      valid()?.detail.files.some(
        (file) => file.id === input.data.part.id && file.accountId === input.data.part.accountId
      )
    )
  }
  async function deliver(raw: unknown, input: unknown): Promise<MailResponse> {
    const win = trusted()
    const parsed = fileReply.safeParse(raw)
    const request = fileInput.safeParse(input)
    const owner = valid()
    if (!win || !owner || !parsed.success || !request.success || !ownsFile(input)) return fail('POLICY')
    const { part, action, bytes, name, finding, messageId } = parsed.data
    if (
      owner.detail.id !== messageId ||
      part.id !== request.data.part.id ||
      part.accountId !== request.data.part.accountId ||
      action !== request.data.action
    )
      return fail('POLICY')
    const jobId = randomUUID()
    if (action === 'preview') {
      if (finding !== 'text' || bytes.length > limits.preview) return fail('UNSUPPORTED')
      preview = { id: jobId, bytes }
    } else {
      const base =
        name
          .replace(/[^\p{L}\p{N}_. -]/gu, '_')
          .slice(0, 100)
          .replace(/^[. ]+/, '') || '附件'
      const suffix = finding === 'text' ? '.txt' : '.download'
      const choice = await dialog.showSaveDialog(win, {
        title: reasons[finding],
        defaultPath: base.endsWith(suffix) ? base : base + suffix
      })
      if (choice.canceled || !choice.filePath || valid() !== owner) return fail('CANCELLED')
      if (!choice.filePath.toLowerCase().endsWith(suffix)) return fail('POLICY')
      await writeFile(choice.filePath, bytes, { mode: 0o600, flag: 'wx', flush: true })
    }
    return { ok: true, value: { jobId } }
  }
  return {
    clear,
    acceptsTranslation(ref: Ref & { renderTicket: string; revision: number }) {
      const d = valid()?.detail
      return (
        !!d &&
        d.renderTicket === ref.renderTicket &&
        d.accountId === ref.accountId &&
        d.id === ref.id &&
        d.revision === ref.revision
      )
    },
    translated(ticket: string, lines: Line[]) {
      if (valid()?.detail.renderTicket !== ticket) return false
      variants = lines
      return true
    },
    invalidate() {
      variants = []
    },
    clearFor(accountId: string) {
      if (active?.detail.accountId === accountId || current?.ref.accountId === accountId) clear()
    },
    ownsFile,
    deliver,
    begin: (ticket: string, input: unknown) => {
      clear()
      current = { ticket, ref: reference.parse(input) }
    },
    accept: (ticket: string, raw: unknown) => {
      const parsed = rendered.safeParse(raw)
      if (!current || ticket !== current.ticket || !parsed.success) return undefined
      if (
        parsed.data.detail.id !== current.ref.id ||
        parsed.data.detail.accountId !== current.ref.accountId
      )
        return undefined
      active = parsed.data
      expires = Date.now() + 10 * 60000
      return active.detail
    }
  }
}
