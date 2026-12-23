import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { secureLaunch } from './secure-launch.mjs'
import { destination } from '../src/shared/reading.ts'
import { sanitize } from '../src/worker/reading/sanitize.ts'

test('链接限 HTTP(S)，禁止文件、凭据、活动内容、无效 CID 和表单', () => {
  for (const url of [
    'file:///tmp/test',
    'mailto:user@example.test',
    'javascript:void(0)',
    'https://a@b.example.test',
    'https://e.example.test/\nfoo',
    'data:text/html,foo'
  ])
    assert.equal(destination(url), null)
  const result = sanitize(
    { id: 'a', accountId: 'b', blocks: [], warnings: [] },
    '<style>@import "https://remote.example.test";</style><img src="cid:a" onerror="alert(1)"><form><input></form><iframe></iframe><svg></svg><p style="color:red">原文</p><a href="https://example.test/r">原始链接</a>',
    [
      {
        id: 'a',
        accountId: 'b',
        partId: 'part',
        mime: 'image/png',
        bytes: Buffer.from('not an image'),
        cid: 'a'
      }
    ]
  )
  assert.equal(result.parts.length, 0)
  assert.doesNotMatch(result.html, /src=|href=|style=|<svg|<input|<form|<script|onerror|<iframe/)
  assert.equal(result.links[0].url, 'https://example.test/r')
  assert.match(result.html, /原文/)
})

test('1.6a 真实 Electron 沙箱只加载当前邮件的安全内嵌图，追踪零请求，正文无接口', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-body-'))
  let app
  t.after(async () => {
    await app?.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  })
  app = await secureLaunch(profile, '--relay-probe-body')
  const { page } = app
  const requests = []
  const failures = []
  page.on('request', (request) => requests.push(request.url()))
  page.on('console', (msg) => {
    if (msg.type() === 'error') failures.push(msg.text().slice(0, 140))
  })
  page.on('requestfailed', (request) => failures.push(request.failure()?.errorText))
  const read = () => page.getByRole('button', { name: '读取隔离样本' }).click()
  await read()
  await page.locator('iframe, [role=alert]').first().waitFor({ timeout: 20000 })
  assert.equal(await page.getByRole('alert').count(), 0, await page.locator('body').innerText())
  assert.equal(await page.locator('iframe').getAttribute('sandbox'), '')
  const view = page.frameLocator('iframe')
  try {
    await view.getByText('通关通知 AWB 8829104').waitFor({ timeout: 6000 })
    await view.locator('img').waitFor({ state: 'attached' })
  } catch (error) {
    t.diagnostic(JSON.stringify({ requests, failures }))
    throw error
  }
  const image = await view.locator('img').evaluate(async (node) => {
    try {
      await node.decode()
    } catch {}
    return {
      width: node.naturalWidth,
      alt: node.alt,
      api: typeof window.mailApi,
      node: typeof window.require,
      src: node.src
    }
  })
  assert.equal(image.width, 1, JSON.stringify({ requests, failures }))
  assert.equal(image.alt, '内嵌图')
  assert.equal(image.api, 'undefined')
  assert.equal(image.node, 'undefined')
  assert.equal(await view.locator('script,frame,iframe,object,form,input,a,svg').count(), 0)
  assert.equal(await page.title(), '往来 · Relay')
  assert.equal(await page.getByText('链接显示的域名与实际目标不同，请核实').count(), 1)
  assert.equal(requests.filter((url) => /^(https?|file|ws):/.test(url)).length, 0)
  assert.equal(requests.filter((url) => url.startsWith('relay-view:')).length, 2)
  const response = await page.evaluate(() =>
    window.mailApi.messages.detail({ accountId: 'local-demo', id: 'notice-0412' })
  )
  assert.ok(response.ok)
  assert.doesNotMatch(JSON.stringify(response), /<script|<iframe|data:image|tracker\.example/)
  const linkId = response.value.blocks.find((b) => b.blockId.startsWith('link:')).blockId.slice(5)
  const denied = await page.evaluate(
    (linkId) =>
      window.mailApi.messages.link({
        message: { accountId: 'local-demo', id: 'notice-0412', revision: 1 },
        linkId,
        approvalId: crypto.randomUUID()
      }),
    linkId
  )
  assert.equal(denied.error.code, 'POLICY')
  const foreign = await page.evaluate(
    (linkId) =>
      window.mailApi.confirm({ purpose: 'openLink', target: linkId, accountId: 'other', revision: 1 }),
    linkId
  )
  assert.equal(foreign.error.code, 'POLICY')
  await page.locator('iframe').waitFor({ state: 'detached' })
  await read()
  const newImage = await view.locator('img').getAttribute('src')
  assert.notEqual(newImage, image.src)
  const retired = await view.locator('img').evaluate(async (node, old) => {
    const copy = document.createElement('img')
    copy.src = old
    try {
      await copy.decode()
      return 'cached'
    } catch {
      return 'denied'
    }
  }, image.src)
  assert.equal(retired, 'denied')
})

test('受控 CID 仅读取同账号、同邮件、经校验的本机加密图片', async (t) => {
  const { mailStore, sample, where } = await import('./mail-store.mjs')
  const { identityStore } = await import('../src/worker/mail/identity.ts')
  const { publish, digest } = await import('../src/worker/storage/objects.ts')
  const { readMessage } = await import('../src/worker/reading/read.ts')
  const { db, vault } = mailStore(t)
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
  const image = await publish(vault, '163', bytes)
  const id = identityStore(db).store(where('163', 1), {
    ...sample,
    html: '<p>正文</p><img src="cid:logo">',
    parts: [{ partId: 'logo', cid: 'logo', mime: 'image/png', filename: 'icon.png', size: bytes.length }]
  })
  const ref = { accountId: '163', id }
  db.prepare(
    "INSERT INTO blobs(account_id,id,object_key,digest,size_bytes,retention,verified_at) VALUES('163','part',?,?,?,'cache',1)"
  ).run(image, digest(bytes), bytes.length)
  db.prepare(
    "UPDATE attachments SET state='available',blob_id='part' WHERE account_id='163' AND message_id=?"
  ).run(id)
  assert.equal((await readMessage(db, ref, vault)).parts.length, 1)
  assert.equal(await readMessage(db, { ...ref, accountId: 'gmail' }, vault), undefined)
  db.prepare("UPDATE blobs SET verified_at=NULL WHERE id='part'").run()
  const result = await readMessage(db, ref, vault)
  assert.equal(result.parts.length, 0)
  assert.match(result.html, /正文/)
})
