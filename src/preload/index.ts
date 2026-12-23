import { contextBridge, ipcRenderer } from 'electron'
import type { MailApi } from '../../docs/v1.4/contracts/mail-api'

const accounts: Pick<
  MailApi['accounts'],
  'list' | 'presets' | 'authorize' | 'test' | 'save' | 'folders' | 'inspectRemoval' | 'remove'
> = {
  list: () => ipcRenderer.invoke('accounts:list'),
  inspectRemoval: (input) => ipcRenderer.invoke('accounts:inspectRemoval', input),
  remove: (input) => ipcRenderer.invoke('accounts:remove', input),
  presets: () => ipcRenderer.invoke('accounts:presets'),
  authorize: (input) => ipcRenderer.invoke('accounts:authorize', input),
  test: (input) => ipcRenderer.invoke('accounts:test', input),
  folders: (input) => ipcRenderer.invoke('accounts:folders', input),
  save: (input) => ipcRenderer.invoke('accounts:save', input)
}
const messages: Pick<MailApi['messages'], 'detail'> = {
  detail: (input) => ipcRenderer.invoke('messages:detail', input)
}
const subscribe: MailApi['subscribe'] = (kind, listener) => {
  if (kind === 'message' && typeof listener === 'function') {
    const revoke = (_event: Electron.IpcRendererEvent, id: string) =>
      listener({ kind: 'message', state: 'retired', id })
    ipcRenderer.on('message:retired', revoke)
    return () => {
      ipcRenderer.off('message:retired', revoke)
    }
  }
  if (kind !== 'sync' || typeof listener !== 'function') throw Error('INPUT')
  const notify = () => listener({ kind: 'sync', state: 'disconnected' })
  const change = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof listener>[0]) =>
    listener(payload)
  ipcRenderer.on('sync:change', change)
  ipcRenderer.on('sync:disconnected', notify)
  return () => {
    ipcRenderer.off('sync:change', change)
    ipcRenderer.off('sync:disconnected', notify)
  }
}
if (process.isMainFrame)
  contextBridge.exposeInMainWorld(
    'mailApi',
    location.search === '?probe=sample'
      ? { messages, subscribe }
      : {
          accounts,
          todos: {
            digest: (input: unknown) => ipcRenderer.invoke('todos:digest', input),
            list: (input: unknown) => ipcRenderer.invoke('todos:list', input),
            configure: (input: unknown) => ipcRenderer.invoke('todos:configure', input),
            create: (input: unknown) => ipcRenderer.invoke('todos:create', input),
            change: (input: unknown) => ipcRenderer.invoke('todos:change', input),
            previewPush: (input: unknown) => ipcRenderer.invoke('todos:previewPush', input),
            push: (input: unknown) => ipcRenderer.invoke('todos:push', input),
            cancel: (input: unknown) => ipcRenderer.invoke('todos:cancel', input)
          },
          ai: {
            brief: (input: unknown) => ipcRenderer.invoke('ai:brief', input),
            terms: (input: unknown) => ipcRenderer.invoke('ai:terms', input),
            read: (input: unknown) => ipcRenderer.invoke('ai:read', input),
            options: (input: unknown) => ipcRenderer.invoke('ai:options', input),
            configure: (input: unknown) => ipcRenderer.invoke('ai:configure', input),
            suggest: (input: unknown) => ipcRenderer.invoke('ai:suggest', input),
            locate: (input: unknown) => ipcRenderer.invoke('ai:locate', input),
            release: (input: unknown) => ipcRenderer.invoke('ai:release', input),
            usage: (input: unknown) => ipcRenderer.invoke('ai:usage', input),
            limits: (input: unknown) => ipcRenderer.invoke('ai:limits', input),
            probe: (input: unknown) => ipcRenderer.invoke('ai:probe', input)
          },
          memory: {
            list: (input: unknown) => ipcRenderer.invoke('memory:list', input),
            history: (input: unknown) => ipcRenderer.invoke('memory:history', input),
            change: (input: unknown) => ipcRenderer.invoke('memory:change', input),
            preferences: (input: unknown) => ipcRenderer.invoke('memory:preferences', input),
            preview: (input: unknown) => ipcRenderer.invoke('memory:preview', input),
            transfer: (input: unknown) => ipcRenderer.invoke('memory:transfer', input),
            apply: (input: unknown) => ipcRenderer.invoke('memory:apply', input)
          },
          outbox: {
            reconcile: (input: unknown) => ipcRenderer.invoke('outbox:reconcile', input),
            repairCopy: (input: unknown) => ipcRenderer.invoke('outbox:repairCopy', input),
            stopTracking: (input: unknown) => ipcRenderer.invoke('outbox:stopTracking', input),
            redraft: (input: unknown) => ipcRenderer.invoke('outbox:redraft', input),
            confirm: (input: unknown) => ipcRenderer.invoke('outbox:confirm', input),
            list: (input: unknown) => ipcRenderer.invoke('outbox:list', input),
            get: (input: unknown) => ipcRenderer.invoke('outbox:get', input),
            cancel: (input: unknown) => ipcRenderer.invoke('outbox:cancel', input)
          },
          storage: {
            lock: (input: unknown) => ipcRenderer.invoke('storage:lock', input),
            drive: (input: unknown) => ipcRenderer.invoke('storage:drive', input),
            recover: (input: unknown) => ipcRenderer.invoke('storage:recover', input),
            backups: () => ipcRenderer.invoke('storage:backups'),
            backup: (input: unknown) => ipcRenderer.invoke('storage:backup', input),
            verify: (input: unknown) => ipcRenderer.invoke('storage:verify', input)
          },
          composer: {
            onFlush: (save: () => Promise<boolean>) => {
              const flush = async (_: Electron.IpcRendererEvent, token: string) => {
                let ok = false
                try {
                  ok = await save()
                } finally {
                  ipcRenderer.send('composer:flushed', token, ok)
                }
              }
              ipcRenderer.on('composer:flush', flush)
              ipcRenderer.send('composer:editing', true)
              return () => {
                ipcRenderer.off('composer:flush', flush)
                ipcRenderer.send('composer:editing', false)
              }
            },
            queue: (input: unknown) => ipcRenderer.invoke('composer:queue', input),
            check: (input: unknown) => ipcRenderer.invoke('composer:check', input),
            preview: (input: unknown) => ipcRenderer.invoke('composer:preview', input),
            remote: (input: unknown) => ipcRenderer.invoke('composer:remote', input),
            attach: (input: unknown) => ipcRenderer.invoke('composer:attach', input),
            picture: (input: unknown) => ipcRenderer.invoke('composer:picture', input),
            get: (input: unknown) => ipcRenderer.invoke('composer:get', input),
            save: (input: unknown) => ipcRenderer.invoke('composer:save', input),
            list: (input: unknown) => ipcRenderer.invoke('composer:list', input),
            create: (input: unknown) => ipcRenderer.invoke('composer:create', input)
          },
          search: {
            parts: (input: unknown) => ipcRenderer.invoke('search:parts', input),
            preview: (input: unknown) => ipcRenderer.invoke('search:preview', input),
            timeline: (input: unknown) => ipcRenderer.invoke('search:timeline', input),
            more: (input: unknown) => ipcRenderer.invoke('search:more', input),
            estimate: (input: unknown) => ipcRenderer.invoke('search:estimate', input),
            manage: (input: unknown) => ipcRenderer.invoke('search:manage', input),
            save: (input: unknown) => ipcRenderer.invoke('search:save', input),
            saved: (input: unknown) => ipcRenderer.invoke('search:saved', input),
            forget: (input: unknown) => ipcRenderer.invoke('search:forget', input),
            query: (input: unknown) => ipcRenderer.invoke('search:query', input),
            index: (input: unknown) => ipcRenderer.invoke('search:index', input)
          },
          sync: {
            run: (input: unknown) => ipcRenderer.invoke('sync:run', input),
            status: (input: unknown) => ipcRenderer.invoke('sync:status', input)
          },
          settings: {
            get: (input: unknown) => ipcRenderer.invoke('settings:get', input),
            update: (input: unknown) => ipcRenderer.invoke('settings:update', input),
            security: (input: unknown) => ipcRenderer.invoke('settings:security', input)
          },
          confirm: (input: unknown) =>
            ipcRenderer.invoke(
              ['stopTracking', 'resend'].includes((input as { purpose: string })?.purpose)
                ? 'outbox:approve'
                : (input as { purpose?: string })?.purpose === 'send'
                  ? 'writing:approve'
                  : (input as { purpose?: string })?.purpose === 'trash'
                    ? 'messages:confirmTrash'
                    : (input as { purpose?: string })?.purpose === 'remove'
                      ? 'accounts:confirmRemoval'
                      : 'reading:confirm',
              input
            ),
          messages: {
            ...messages,
            change: (input: unknown) => ipcRenderer.invoke('messages:change', input),
            list: (input: unknown) => ipcRenderer.invoke('messages:list', input),
            file: (input: unknown) => ipcRenderer.invoke('messages:file', input),
            link: (input: unknown) => ipcRenderer.invoke('messages:link', input)
          },
          subscribe
        }
  )

if (process.isMainFrame && !location.search) {
  const connectivity = () => ipcRenderer.send('sync:connectivity', navigator.onLine)
  window.addEventListener('offline', connectivity)
  window.addEventListener('online', connectivity)
  if (!navigator.onLine) connectivity()
}
