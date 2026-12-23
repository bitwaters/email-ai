import { screenLock } from './lock'
import { chooseTarget, recover } from './portable'
import { chooseFiles } from './memory-files'
import { retryApproval } from './retry.mts'
import { sendApproval } from './send.mts'
import { removalApproval } from './removal.mts'
import { trashApproval } from './trash.mts'
import { syncChange } from '../shared/inbox'
import { serveReading } from './reading'
import {
  app,
  clipboard,
  powerMonitor,
  dialog,
  ipcMain,
  utilityProcess,
  type BrowserWindow,
  type UtilityProcess
} from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { errors, fail, inputs, outputs, type Channel, type Response } from '../shared/accounts'
import { unlockProbe } from './vault'

// One writer per profile. On timeout, wait for confirmed exit before reopening.
export function serveLocalMail(
  window: () => BrowserWindow | undefined,
  url: string,
  onPending: (n: number) => void
) {
  let transfer: AbortController | undefined
  const lock = screenLock(
    window,
    url,
    async (high) => {
      reading.clear()
      preview = undefined
      transfer?.abort()
      if (high) await closeWorker()
    },
    () => editing
  )
  const trusted = () => (lock.locked() ? undefined : window())
  const send = sendApproval()
  ipcMain.handle('writing:approve', async (event, input) => {
    const win = trusted()
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== url
    )
      return fail('POLICY')
    const approvalId = await send.confirm(input, async (detail) => {
      const result = await dialog.showMessageBox(win, {
        type: 'question',
        message: '确认提交到本机模拟邮箱？',
        detail,
        buttons: ['取消', '确认模拟发送'],
        cancelId: 0,
        defaultId: 0
      })
      return (
        result.response === 1 &&
        win === trusted() &&
        !win.isDestroyed() &&
        win.webContents.getURL() === url
      )
    })
    return approvalId ? { ok: true, value: { approvalId } } : fail('CANCELLED')
  })
  const retry = retryApproval()
  ipcMain.handle('outbox:approve', async (event, input) => {
    const win = trusted()
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== url
    )
      return fail('POLICY')
    const approvalId = await retry.confirm(input, async (detail) => {
      const result = await dialog.showMessageBox(win, {
        type: 'question',
        message: input?.purpose === 'stopTracking' ? '永久停止追查此任务？' : '再次确认模拟提交？',
        detail,
        buttons: ['取消', input?.purpose === 'stopTracking' ? '永久停止追查' : '确认模拟发送'],
        cancelId: 0,
        defaultId: 0
      })
      return (
        result.response === 1 &&
        win === trusted() &&
        !win.isDestroyed() &&
        win.webContents.getURL() === url
      )
    })
    return approvalId ? { ok: true, value: { approvalId } } : fail('CANCELLED')
  })
  const reading = serveReading(trusted, url)
  const trash = trashApproval()
  const removal = removalApproval()
  const addresses = new Map<string, string>()
  ipcMain.handle('accounts:confirmRemoval', async (event, input) => {
    const win = trusted()
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== url
    )
      return fail('POLICY')
    const approvalId = await removal.confirm(input, async (plan, purge) => {
      const address = addresses.get(plan.accountId)
      if (!address) return false
      const answer = await dialog.showMessageBox(win, {
        type: 'warning',
        message: purge ? '清除 ' + address + ' 的本机资料？' : '断开 ' + address + ' 并保留资料？',
        detail: purge
          ? '将移除 ' +
            plan.localMessages +
            ' 封邮件、' +
            plan.localDrafts +
            ' 份草稿、' +
            plan.localArchives +
            ' 封本地归档、' +
            plan.localFiles +
            ' 个本机文件以及 ' +
            plan.affectedSearches +
            ' 项保存的搜索。待同步操作 ' +
            plan.pendingChanges +
            ' 项。已停止追查的发件记录 ' +
            plan.stoppedSends +
            ' 项。待核费用 ' +
            plan.pendingCharges +
            ' 项，已用和待核金额保留匿名合计。清除会删除本机的发件证据，建议先备份。此操作无法撤销，不会删除远端邮件。'
          : '已下载的资料仍可在本机阅读。重新连接时需要重新授权。',
        buttons: ['取消', purge ? '清除本机资料' : '断开并保留资料'],
        cancelId: 0,
        defaultId: 0
      })
      return (
        answer.response === 1 &&
        trusted() === win &&
        !win.isDestroyed() &&
        win.webContents.getURL() === url
      )
    })
    return approvalId ? { ok: true, value: { approvalId } } : fail('CANCELLED')
  })
  ipcMain.handle('messages:confirmTrash', async (event, input) => {
    const win = trusted()
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== url
    )
      return fail('POLICY')
    const approvalId = await trash.confirm(input, async (count) => {
      const answer = await dialog.showMessageBox(win, {
        type: 'warning',
        message: '将选中的 ' + count + ' 封邮件移到原邮箱回收站？',
        detail: '操作会同步到使用该模拟邮箱的其他设备。只想在本机隐藏时，可以选择本地归档。',
        buttons: ['取消', '移至回收站'],
        cancelId: 0,
        defaultId: 0
      })
      return (
        answer.response === 1 &&
        trusted() === win &&
        !win.isDestroyed() &&
        win.webContents.getURL() === url
      )
    })
    return approvalId ? { ok: true, value: { approvalId } } : fail('CANCELLED')
  })
  let preview: ReturnType<(typeof outputs)['todos:previewPush']['parse']> | undefined
  let worker: UtilityProcess | undefined
  let opening: Promise<boolean> | undefined
  let restoring = false
  let editing = false
  ipcMain.on('composer:editing', (event, active) => {
    if (event.sender === trusted()?.webContents) editing = active === true
  })
  async function closeWorker() {
    const active = worker
    if (active)
      await new Promise<void>((resolve) => {
        active.once('exit', () => resolve())
        active.kill()
      })
  }
  let quitting = false
  let failure: keyof typeof errors = 'UNAVAILABLE'
  const pending = new Map<
    string,
    { kind: Channel; input: unknown; clear: () => void; finish: (r: Response) => void }
  >()
  let online = true
  powerMonitor.on('suspend', () => worker?.postMessage({ kind: 'connectivity', state: 'suspend' }))
  powerMonitor.on('resume', () => worker?.postMessage({ kind: 'connectivity', state: 'resume' }))
  ipcMain.on('sync:connectivity', (event, value) => {
    const win = trusted()
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== url ||
      typeof value !== 'boolean'
    )
      return
    online = value
    worker?.postMessage({ kind: 'connectivity', state: online ? 'online' : 'offline' })
  })
  function start() {
    const child = utilityProcess.fork(join(__dirname, 'worker.js'), [], { serviceName: 'Relay Mail' })
    worker = child
    failure = 'UNAVAILABLE'
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const timer = setTimeout(() => child.kill(), 25000)
    child.on('message', (data) => {
      if (worker !== child) return
      if (typeof data?.ready === 'boolean') {
        clearTimeout(timer)
        if (!data.ready) {
          failure = 'STORAGE'
          child.kill()
        } else {
          child.postMessage({ kind: 'connectivity', state: online ? 'online' : 'offline' })
          if (data.cleanupIncomplete) {
            const win = trusted()
            if (win && !win.isDestroyed())
              void dialog.showMessageBox(win, {
                type: 'warning',
                message: errors.NEEDS_REVIEW,
                detail: '账号已移除，部分本机文件或搜索索引仍待清理。'
              })
          }
          resolve(true)
        }
        return
      }
      if (Number.isSafeInteger(data?.outgoing)) {
        onPending(data.outgoing)
        return
      }
      if (data?.change) {
        const parsed = syncChange.safeParse(data.change)
        const win = trusted()
        if (parsed.success && win && !win.isDestroyed() && win.webContents.getURL() === url)
          win.webContents.send('sync:change', parsed.data)
        return
      }
      const entry = pending.get(data?.ticket)
      if (!entry) return
      if (entry.kind === 'messages:detail' && data.view) {
        const message = reading.accept(data.ticket, data.view)
        return entry.finish(message ? { ok: true, value: message } : fail('UNAVAILABLE'))
      }
      if (entry.kind === 'messages:file' && data.file) {
        entry.clear()
        void reading
          .deliver(data.file, entry.input)
          .catch(() => fail('STORAGE'))
          .then(entry.finish)
        return
      }
      const code = data.result?.error?.code
      if (
        code === 'STORAGE' &&
        entry.kind === 'messages:file' &&
        data.result.error.reason === '磁盘空间不足，附件尚未保存'
      )
        return entry.finish({
          ok: false,
          error: { code: 'STORAGE', reason: '磁盘空间不足，附件尚未保存', correlationId: randomUUID() }
        })
      if (data.result?.ok !== true)
        return entry.finish(fail(Object.hasOwn(errors, code) ? code : 'UNAVAILABLE'))
      const parsed = outputs[entry.kind].safeParse(data.result.value)
      if (parsed.success) {
        if (entry.kind === 'todos:previewPush') {
          preview = outputs['todos:previewPush'].parse(parsed.data)
          if (preview.previewId !== data.ticket) return entry.finish(fail('POLICY'))
        }
        if (entry.kind === 'ai:locate' && inputs['ai:locate'].parse(entry.input).copy) {
          const win = trusted()
          if (!win || win.isDestroyed() || win.webContents.getURL() !== url)
            return entry.finish(fail('POLICY'))
          try {
            clipboard.writeText(
              outputs['ai:locate']
                .parse(parsed.data)
                .changes.map((p) => p.replacement)
                .join('\n')
            )
          } catch {
            return entry.finish(fail('UNAVAILABLE'))
          }
        }
        if (
          entry.kind === 'ai:read' &&
          !reading.translated(
            inputs['ai:read'].parse(entry.input).renderTicket,
            outputs['ai:read'].parse(parsed.data)
          )
        )
          return entry.finish(fail('POLICY'))
        if (
          [
            'ai:configure',
            'memory:preferences',
            'memory:change',
            'memory:apply',
            'settings:security'
          ].includes(entry.kind) ||
          (entry.kind === 'ai:terms' &&
            ['apply', 'remove'].includes(inputs['ai:terms'].parse(entry.input).action))
        )
          reading.invalidate()
        if (entry.kind === 'outbox:get') retry.observe(outputs['outbox:get'].parse(parsed.data))
        if (entry.kind === 'composer:check')
          send.observe(
            inputs['composer:check'].parse(entry.input).draft,
            outputs['composer:check'].parse(parsed.data)
          )
        if (entry.kind === 'accounts:inspectRemoval')
          removal.observe(outputs['accounts:inspectRemoval'].parse(parsed.data))
        if (entry.kind === 'accounts:list') {
          addresses.clear()
          for (const a of outputs['accounts:list'].parse(parsed.data))
            addresses.set(a.accountId, a.address)
        }
        if (entry.kind === 'accounts:save') {
          const a = outputs['accounts:save'].parse(parsed.data)
          addresses.set(a.accountId, a.address)
        }
      }
      entry.finish(parsed.success ? { ok: true, value: parsed.data } : fail('STORAGE'))
    })
    child.once('exit', () => {
      clearTimeout(timer)
      if (worker !== child) return
      reading.clear()
      trash.clear()
      send.clear()
      retry.clear()
      addresses.clear()
      removal.clear()
      worker = undefined
      opening = undefined
      resolve(false)
      for (const entry of pending.values()) entry.finish(fail(failure))
      const win = trusted()
      if (
        !restoring &&
        failure === 'UNAVAILABLE' &&
        !quitting &&
        win &&
        !win.isDestroyed() &&
        win.webContents.getURL() === url
      )
        win.webContents.send('sync:disconnected')
    })
    child.once(
      'spawn',
      () =>
        void unlockProbe(child, 'simulated').catch(() => {
          if (worker === child) {
            failure = 'LOCKED'
            child.kill()
          }
        })
    )
    return promise
  }
  app.once('will-quit', () => {
    quitting = true
    transfer?.abort()
    worker?.kill()
  })
  for (const kind of Object.keys(inputs) as Channel[]) {
    ipcMain.handle(kind, async (event, input) => {
      const win = trusted()
      if (
        !win ||
        win.isDestroyed() ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== url
      )
        return fail('POLICY')
      const parsed = inputs[kind].safeParse(input)
      if (!parsed.success) return fail('INPUT')
      if (restoring) return fail('UNAVAILABLE')
      let files,
        approved = false
      if (kind === 'storage:recover') {
        if (editing || pending.size || quitting) return fail('UNAVAILABLE')
        restoring = true
        transfer = new AbortController()
        try {
          await closeWorker()
          const r = await recover(
            win,
            input,
            () =>
              restoring &&
              !quitting &&
              trusted() === win &&
              !win.isDestroyed() &&
              win.webContents.getURL() === url,
            transfer.signal
          )
          if (r.ok) {
            onPending(0)
            setImmediate(() => {
              if (!win.isDestroyed()) void win.loadURL(url)
            })
          }
          return r
        } catch {
          return fail('STORAGE')
        } finally {
          transfer = undefined
          restoring = false
        }
      }
      if (kind === 'storage:drive' && ['configure', 'migration'].includes(input.action)) {
        try {
          files = await chooseTarget(win)
        } catch {
          return fail('STORAGE')
        }
        if (!files) return fail('CANCELLED')
      }
      if (kind === 'storage:drive' && input.action === 'pin' && !input.value) {
        const decision = await dialog.showMessageBox(win, {
          message: '解除对此恢复点的长期保护？',
          buttons: ['取消', '解除保护'],
          defaultId: 0,
          cancelId: 0
        })
        if (decision.response !== 1) return fail('CANCELLED')
      }
      if (kind === 'todos:cancel' && preview?.previewId === input.previewId) preview = undefined
      if (kind === 'todos:push') {
        const p = preview
        if (!p || p.previewId !== input.previewId || p.expiresAt <= Date.now()) return fail('POLICY')
        preview = undefined
        const answer = await dialog.showMessageBox(win, {
          type: 'question',
          message: '确认推送到本机模拟接收端？',
          detail: p.targetLabel + '\n' + p.redactedContent,
          buttons: ['取消', '确认推送'],
          defaultId: 0,
          cancelId: 0
        })
        if (answer.response !== 1) return fail('CANCELLED')
        approved = true
      }
      if (kind === 'search:manage' && ['start', 'clear'].includes(input.action)) {
        const answer = await dialog.showMessageBox(win, {
          type: 'question',
          message:
            input.action === 'clear' ? '清理所选模型的本机向量索引？' : '按已估算范围应用语义索引设置？',
          detail: '仅处理当前选择的模拟邮箱。不会调用外部服务或删除邮件。',
          buttons: ['取消', '确认'],
          defaultId: 0,
          cancelId: 0
        })
        if (answer.response !== 1) return fail('CANCELLED')
        approved = true
      }
      if (kind === 'memory:transfer') {
        files = await chooseFiles(win, input.mode).catch(() => undefined)
        if (!files) return fail('CANCELLED')
      }
      if (
        kind === 'memory:apply' ||
        (kind === 'memory:change' && ['confirm', 'rollback', 'delete'].includes(input.action))
      ) {
        const question =
          kind === 'memory:apply'
            ? '恢复为待确认的本机记忆？'
            : input.action === 'delete'
              ? '删除这条记忆及全部版本？'
              : input.action === 'rollback'
                ? '使用选定的历史版本？'
                : '已独立核实这条记忆的内容与来源？'
        const result = await dialog.showMessageBox(win, {
          type: 'warning',
          message: question,
          detail:
            input.action === 'delete'
              ? '当前记忆库中将无法找回。已有备份仍按原策略保留。'
              : '此操作只影响本机，不会修改或发送邮件。',
          buttons: ['取消', '确认'],
          cancelId: 0,
          defaultId: 0
        })
        if (result.response !== 1) return fail('CANCELLED')
        approved = true
      }
      if (
        (files || approved) &&
        (trusted() !== win || win.isDestroyed() || win.webContents.getURL() !== url)
      )
        return fail('POLICY')
      if (kind === 'messages:change' && input?.action === 'trash' && !trash.consume(parsed.data))
        return fail('POLICY')
      if (kind === 'composer:attach' && [...pending.values()].some((j) => j.kind === kind))
        return fail('UNAVAILABLE')
      if (kind === 'ai:read' && !reading.acceptsTranslation(inputs['ai:read'].parse(input)))
        return fail('POLICY')
      if (kind === 'messages:file' && !reading.ownsFile(parsed.data)) return fail('POLICY')
      if (kind === 'messages:file' && [...pending.values()].some((entry) => entry.kind === kind))
        return fail('UNAVAILABLE')
      if (kind === 'accounts:test' && [...pending.values()].some((entry) => entry.kind === kind))
        return fail('UNAVAILABLE')
      if (lock.locked() || restoring || quitting || !(await (opening ??= start())) || !worker)
        return fail(failure)
      // No file transfer, reauthorization or index rebuild can overlap deletion.
      const jobs = [...pending.values()]
      if (
        jobs.some((j) => j.kind === 'accounts:remove') &&
        !['sync:status', 'messages:list', 'accounts:folders', 'settings:get'].includes(kind)
      )
        return fail('UNAVAILABLE')
      if (kind === 'accounts:remove') {
        if (!removal.consume(parsed.data)) return fail('POLICY')
        if (
          jobs.some(
            (j) =>
              j.kind.startsWith('search:') ||
              [
                'memory:transfer',
                'messages:file',
                'composer:attach',
                'composer:picture',
                'messages:detail',
                'search:query',
                'search:index',
                'accounts:test',
                'accounts:save'
              ].includes(j.kind)
          )
        )
          return fail('UNAVAILABLE')
      }
      const child = worker
      const ticket = randomUUID()
      if (kind === 'messages:detail') reading.begin(ticket, parsed.data)
      const { promise, resolve } = Promise.withResolvers<Response>()
      const timer = setTimeout(
        () => {
          if (kind === 'messages:file') pending.get(ticket)?.finish(fail('UNSUPPORTED'))
          else child.kill()
        },
        kind.startsWith('storage:') || kind.startsWith('search:')
          ? 300000
          : kind === 'messages:file'
            ? 45000
            : 30000
      )
      pending.set(ticket, {
        kind,
        input: parsed.data,
        clear: () => clearTimeout(timer),
        finish: (r) => {
          clearTimeout(timer)
          pending.delete(ticket)
          if (
            kind === 'accounts:remove' &&
            input.action === 'purgeLocal' &&
            (r.ok || r.error.code === 'NEEDS_REVIEW')
          )
            reading.clearFor(input.accountId)
          if (
            kind === 'accounts:remove' &&
            !r.ok &&
            r.error.code === 'NEEDS_REVIEW' &&
            !win.isDestroyed()
          )
            void dialog.showMessageBox(win, {
              type: 'warning',
              message: errors.NEEDS_REVIEW,
              detail: '账号已移除，部分本机文件或搜索索引仍待清理。'
            })
          resolve(r)
        }
      })
      const job = {
        kind,
        input: parsed.data,
        ticket,
        reviewKey:
          kind === 'outbox:confirm' || kind === 'outbox:stopTracking' ? retry.consume(parsed.data) : '',
        files,
        authorized: approved || (kind === 'composer:queue' && send.consume(parsed.data))
      }
      if (kind === 'messages:detail' || kind === 'messages:file') {
        void unlockProbe(child, 'simulated', job).catch(() =>
          pending.get(ticket)?.finish(fail('LOCKED'))
        )
      } else child.postMessage(job)
      return promise
    })
  }
  return lock
}
