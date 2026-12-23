import { portable, drive } from './storage/portable'
let media: ReturnType<typeof drive>
import { upgrade } from './storage/upgrade'
import { protect } from './storage/protect'
import { taskService, isTask } from './tasks/service'
let todos: ReturnType<typeof taskService>
import { aiService, isAI } from './ai/service'
import { revokeSessions } from './ai/memory'
let ai: ReturnType<typeof aiService>
import { recoverBilling } from './ai/budget'
import todosV16 from './storage/todos-v16.sql?raw'
import aiV15 from './storage/ai-v15.sql?raw'
import { reviewOnConnect } from './writing/sent'
import { daily } from './storage/daily'
let points: ReturnType<typeof daily>
import { recoverQueue, wake, unfinished } from './writing/resume'
let sleepAt = 0
let lastCount = -1
function notifyQueue() {
  if (!core) return
  const count = unfinished(core)
  if (count !== lastCount) {
    lastCount = count
    process.parentPort.postMessage({ outgoing: count })
  }
}
import sentV14 from './storage/sent-v14.sql?raw'
import { delivery, isDelivery } from './writing/delivery'
let outgoing: ReturnType<typeof delivery>
import outboxV13 from './storage/outbox-v13.sql?raw'
import draftsV12 from './storage/drafts-v12.sql?raw'
import { cloudDrafts } from './writing/cloud'
let cloud: ReturnType<typeof cloudDrafts>
let network = true,
  awake = true
import type { Vault } from './storage/database'
let mailVault: Vault
import { writing } from './writing/compose'
import removalV11 from './storage/removal-v11.sql?raw'
import { removalService } from './mail/removal'
let removal: ReturnType<typeof removalService> | undefined
import rulesV10 from './storage/rules-v10.sql?raw'
import { rules } from './mail/categories'
import { vectors } from './search/vectors'
import { loadVector } from './storage/vector'
import { explore } from './search/explore'
let lookup: ReturnType<typeof explore>
import { localSearch } from './storage/local-search'
import searchSchema from './storage/search-v1.sql?raw'
let search: ReturnType<typeof localSearch> | undefined
import retentionV9 from './storage/retention-v9.sql?raw'
import intentsV8 from './storage/intents-v8.sql?raw'
import devicesV7 from './storage/devices-v7.sql?raw'
import { inboxService } from './mail/inbox'
let inbox: ReturnType<typeof inboxService> | undefined
import { review } from './reading/risk'
import { fileAction } from './reading/files'
import securityV6 from './storage/security-v6.sql?raw'
import reconcileV5 from './storage/reconcile-v5.sql?raw'
import pagesV4 from './storage/pages-v4.sql?raw'
import locationsV3 from './storage/locations-v3.sql?raw'
import accountsV2 from './storage/accounts-v2.sql?raw'
import { openDatabase } from './storage/database'
import schema from './storage/core-v1.sql?raw'
import { fail, inputs, type Operation } from '../shared/accounts'
import type { accountService } from './mail/accounts'
let local: ReturnType<typeof accountService> | undefined
let core: ReturnType<typeof openDatabase> | undefined
let bodyProbe = false
import { verifyStore } from './storage/probe'
import { failureCode, type ProbeStage } from '../shared/storage-probe'
import { randomUUID } from 'node:crypto'
import { ownsSample, request, sample, type Detail } from '../shared/messages'

function readSample(): Detail {
  return {
    ...sample,
    subject: '材料进场与发票核对',
    revision: 1,
    time: Date.UTC(2026, 3, 12),
    unread: true,
    flagged: false,
    attachmentCount: 0,
    from: { address: 'site@example.test', label: '现场组' },
    to: [{ address: 'me@example.test' }],
    cc: [],
    renderTicket: randomUUID(),
    blocks: [{ blockId: 'body', text: '请核对已到场的 200 箱材料及发票 INV-2026-0412。' }],
    files: [],
    warnings: []
  }
}

const openCurrent = (vault: Vault) =>
  upgrade(vault, schema, [
    accountsV2,
    locationsV3,
    pagesV4,
    reconcileV5,
    securityV6,
    devicesV7,
    intentsV8,
    retentionV9,
    rulesV10,
    removalV11,
    draftsV12,
    outboxV13,
    sentV14,
    aiV15,
    todosV16
  ])
let probe: { hold: boolean } | undefined
process.parentPort.on('message', ({ data, ports }) => {
  if (data?.kind === 'portable' && ports[0]) {
    const port = ports[0]
    port.once('message', ({ data: s }) => {
      void portable(
        s,
        (summary) =>
          new Promise((resolve) => {
            port.once('message', ({ data: answer }) => resolve(answer))
            port.postMessage({ summary })
          }),
        openCurrent
      )
        .then((jobId) => port.postMessage({ jobId }))
        .catch(() => port.postMessage({ failed: true }))
    })
    port.start()
    return
  }
  if (data?.kind === 'open-simulation' && ports[0]) {
    const port = ports[0]
    port.once('message', async ({ data: vault }) => {
      try {
        const { accountService } = await import('./mail/accounts')
        core = await openCurrent(vault)
        mailVault = { dir: vault.dir, key: Buffer.from(vault.key), fresh: false }
        const writable = protect(core, mailVault, () => process.parentPort.postMessage({ ready: false }))
        setInterval(writable, 5000).unref()
        cloud = cloudDrafts(core, mailVault)
        local = accountService(core)
        recoverBilling(core)
        ai = aiService(core)
        recoverQueue(core)
        points = daily(core, mailVault)
        media = drive(core, mailVault)
        notifyQueue()
        outgoing = delivery(core, mailVault, () => network && awake)
        setInterval(() => {
          if (awake)
            void outgoing
              .tick()
              .then(notifyQueue)
              .catch(() => {})
        }, 250).unref()
        bodyProbe = vault.bodyProbe === true
        inbox = inboxService(
          core,
          (accountId, state) => {
            process.parentPort.postMessage({ change: { kind: 'sync', accountId, state } })
            if (state === 'completed') setImmediate(() => void indexParts())
          },
          { gap: vault.testGap, vault: { dir: vault.dir, key: Buffer.from(vault.key), fresh: false } }
        )
        search = localSearch(
          core!,
          { dir: vault.dir, key: Buffer.from(vault.key), fresh: false },
          searchSchema,
          (id) => {
            const state = inbox!.status(id)
            return (
              state.state !== 'completed' &&
              (!state.lastChecked || state.failed > 0 || !['paused', 'offline'].includes(state.state))
            )
          }
        )
        const indexParts = async () => {
          let changed = false
          try {
            while (await search!.extractNext()) changed = true
          } catch {
            /* retry on the next sync */
          }
          if (changed)
            for (const id of core!
              .prepare('SELECT id FROM accounts WHERE disconnected=0')
              .pluck()
              .all() as string[])
              process.parentPort.postMessage({
                change: { kind: 'sync', accountId: id, state: inbox!.status(id).state }
              })
        }
        setTimeout(indexParts, 1000).unref()
        setInterval(indexParts, 30000).unref()
        const semantic = vectors(core, mailVault, loadVector)
        lookup = explore(core, search, semantic)
        removal = removalService(core, {
          disconnect: async (id) => {
            revokeSessions(core!, id)
            await inbox!.disconnect(id)
          },
          cleanup: inbox.cleanup,
          purge: (id) => {
            semantic.purge(id)
            search!.purge(id)
          }
        })
        const cleanupIncomplete = !(await removal.resume())
        todos = taskService(core, (id) => inbox!.status(id).state !== 'completed')
        inbox.connect()
        const schedule = () => {
          if (awake && !media.busy)
            void points
              .due()
              .then(() => media.run({ action: 'due' }))
              .catch(() => {})
        }
        setTimeout(schedule, 30000).unref()
        setInterval(schedule, 3600000).unref()
        process.parentPort.postMessage({ ready: true, cleanupIncomplete })
      } catch {
        process.parentPort.postMessage({ ready: false })
      } finally {
        vault.key.fill(0)
        port.close()
      }
    })
    port.start()
    return
  }
  if (data?.kind === 'connectivity') {
    inbox?.setConnectivity(data.state)
    if (data.state === 'online' || data.state === 'offline') network = data.state === 'online'
    else {
      awake = data.state === 'resume'
      if (!awake) sleepAt = Date.now()
      if (awake && sleepAt && core) {
        wake(core, sleepAt, Date.now())
        sleepAt = 0
      }
    }
    void cloud?.resume(network && awake).catch(() => {})
    return
  }
  if (local && data && Object.hasOwn(inputs, data.kind)) {
    const { kind, ticket } = data
    const parsed = inputs[kind as keyof typeof inputs].safeParse(data.input)
    if (!parsed.success) return process.parentPort.postMessage({ ticket, result: fail('INPUT') })
    const op = { kind, input: parsed.data } as Operation
    if (isTask(op)) {
      void todos(op, ticket, data.authorized === true)
        .then((value) => process.parentPort.postMessage({ ticket, result: { ok: true, value } }))
        .catch((error) =>
          process.parentPort.postMessage({
            ticket,
            result: fail(
              ['POLICY', 'INPUT', 'CONFLICT', 'NETWORK'].includes(error.message)
                ? error.message
                : 'STORAGE'
            )
          })
        )
      return
    }
    if (isAI(op)) {
      void ai(op, data.authorized === true, data.files).then((result) =>
        process.parentPort.postMessage({ ticket, result })
      )
      return
    }
    if (op.kind === 'storage:drive') {
      if (op.input.action === 'due' || points.busy)
        return process.parentPort.postMessage({ ticket, result: fail('UNAVAILABLE') })
      void media
        .run(op.input, data.files)
        .then((value) => process.parentPort.postMessage({ ticket, result: { ok: true, value } }))
        .catch(() => process.parentPort.postMessage({ ticket, result: fail('STORAGE') }))
      return
    }
    if (op.kind === 'storage:recover') return
    if (op.kind === 'storage:backups' || op.kind === 'storage:backup' || op.kind === 'storage:verify') {
      const run = async () => {
        if (op.kind === 'storage:backups') return points.list()
        const result =
          op.kind === 'storage:verify' ? await points.verify(op.input.id) : await points.take()
        return { jobId: result.id }
      }
      void run()
        .then((value) => process.parentPort.postMessage({ ticket, result: { ok: true, value } }))
        .catch(() => process.parentPort.postMessage({ ticket, result: fail('STORAGE') }))
      return
    }
    if (op.kind === 'accounts:remove' && (points.busy || media.busy)) {
      process.parentPort.postMessage({ ticket, result: fail('UNAVAILABLE') })
      return
    }
    if (isDelivery(op)) {
      void outgoing
        .dispatch(op, data.reviewKey ?? '')
        .then((result) => process.parentPort.postMessage({ ticket, result }))
      return
    }
    if (isWriting(op)) {
      void writing(core!, mailVault, cloud, op, data.authorized === true)
        .then((r) => {
          notifyQueue()
          return r
        })
        .catch(() => fail('STORAGE'))
        .then((result) => process.parentPort.postMessage({ ticket, result }))
      return
    }
    if (op.kind === 'accounts:inspectRemoval' || op.kind === 'accounts:remove') {
      Promise.resolve()
        .then(() =>
          op.kind === 'accounts:inspectRemoval'
            ? removal!.inspect(op.input.accountId)
            : removal!.remove(op.input)
        )
        .catch(() => fail('STORAGE'))
        .then((result) => process.parentPort.postMessage({ ticket, result }))
      return
    }
    if (
      op.kind === 'search:estimate' ||
      op.kind === 'search:manage' ||
      op.kind === 'search:more' ||
      op.kind === 'search:parts' ||
      op.kind === 'search:preview' ||
      op.kind === 'search:timeline'
    ) {
      void lookup(op, data.authorized === true).then((result) =>
        process.parentPort.postMessage({ ticket, result })
      )
      return
    }
    if (op.kind === 'search:save' || op.kind === 'search:saved' || op.kind === 'search:forget') {
      Promise.resolve()
        .then(() => search!.saved(op))
        .catch(() => fail('STORAGE'))
        .then((result) => process.parentPort.postMessage({ ticket, result }))
      return
    }
    if (op.kind === 'search:index' || op.kind === 'search:query') {
      void search!
        .dispatch(op)
        .catch(() => fail('STORAGE'))
        .then((result) => process.parentPort.postMessage({ ticket, result }))
      return
    }
    if (
      op.kind === 'messages:change' ||
      op.kind === 'messages:list' ||
      op.kind === 'sync:status' ||
      op.kind === 'sync:run'
    ) {
      void inbox!
        .dispatch(op)
        .catch(() => fail('STORAGE'))
        .then((result) => process.parentPort.postMessage({ ticket, result }))
      return
    }
    if (op.kind === 'settings:get' || op.kind === 'settings:update') {
      try {
        process.parentPort.postMessage({ ticket, result: rules(core!, op) })
      } catch {
        process.parentPort.postMessage({ ticket, result: fail('STORAGE') })
      }
      return
    }
    if (op.kind === 'settings:security') {
      try {
        process.parentPort.postMessage({ ticket, result: review(core!, op.input) })
      } catch {
        process.parentPort.postMessage({ ticket, result: fail('STORAGE') })
      }
      return
    }
    if (op.kind === 'messages:detail' || op.kind === 'messages:file') {
      const port = ports[0]
      if (!port) return process.parentPort.postMessage({ ticket, result: fail('POLICY') })
      port.once('message', async ({ data: vault }) => {
        try {
          if (op.kind === 'messages:file') {
            if (op.input.action !== 'preview' && op.input.action !== 'saveAs') {
              const result = await inbox!.file(op.input.part, op.input.action)
              process.parentPort.postMessage({ ticket, result })
              return
            }
            const result = await fileAction(core!, vault, op.input.part, op.input.action)
            process.parentPort.postMessage(
              result.error ? { ticket, result: fail(result.error) } : { ticket, file: result.file }
            )
            return
          }
          inbox?.hydrate(op.input)
          const { probeBody, readMessage } = await import('./reading/read')
          const view =
            bodyProbe && ownsSample(op.input)
              ? probeBody(readSample())
              : await readMessage(core!, op.input, vault)
          process.parentPort.postMessage(view ? { ticket, view } : { ticket, result: fail('POLICY') })
        } catch {
          process.parentPort.postMessage({ ticket, result: fail('UNAVAILABLE') })
        } finally {
          vault.key.fill(0)
          port.close()
        }
      })
      port.start()
      return
    }
    void local(op)
      .catch(() => fail('STORAGE'))
      .then((result) => {
        if (
          op.kind === 'accounts:save' &&
          result.ok &&
          typeof result.value === 'object' &&
          'accountId' in result.value
        )
          inbox?.connect(result.value.accountId)
        if (
          op.kind === 'accounts:test' &&
          'refreshAccountId' in op.input.settings &&
          op.input.settings.reauthorization &&
          result.ok
        ) {
          reviewOnConnect(core!, op.input.settings.refreshAccountId)
          inbox?.connect(op.input.settings.refreshAccountId)
        }
        process.parentPort.postMessage({ ticket, result })
      })
    return
  }
  if (data?.kind === 'probe') {
    probe = { hold: data.hold === true }
    return
  }
  if (data?.kind === 'unlock' && ports[0]) {
    const port = ports[0]
    port.once('message', async ({ data: vault }) => {
      let stage: ProbeStage = 'open'
      try {
        process.parentPort.postMessage(await verifyStore(vault, readSample(), (next) => { stage = next }))
      } catch (error) {
        process.parentPort.postMessage({ stage, reason: failureCode(error) })
      } finally {
        vault.key.fill(0)
        port.close()
      }
    })
    port.start()
    return
  }
  const parsed = request.safeParse(data)
  if (!parsed.success) return
  const { ticket, ref } = parsed.data
  if (probe) {
    process.parentPort.postMessage({ kind: 'claimed', ticket })
    if (probe.hold) return
  }
  process.parentPort.postMessage({ ticket, message: ownsSample(ref) ? readSample() : null })
})

function isWriting(op: Operation): op is Extract<Operation, { kind: `composer:${string}` }> {
  return op.kind.startsWith('composer:')
}
