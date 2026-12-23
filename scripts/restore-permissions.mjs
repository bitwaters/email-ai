// Supplemental packaged-app acceptance. Only a disposable process with the test inspector.
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { writeApp } from '../tests/write-app.mjs'
import { main, nativeDecision } from '../tests/native-decision.mjs'
const cleanup = []
const results = []
try {
  const c = await writeApp({ after: (f) => cleanup.push(f) }, '--inspect=0')
  const p = c.page
  const lock = (mode) => p.evaluate((m) => window.mailApi.storage.lock(m), mode)
  await main(
    c,
    `(()=>{
 const {session}=process.mainModule.require('electron')
 globalThis.externalRequests=0
 session.defaultSession.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(_,cb)=>{globalThis.externalRequests++;cb({cancel:true})})
 return true
 })()`
  )
  for (const mode of ['standard', 'privacy', 'high']) {
    if (mode !== 'standard') {
      const key = join(c.profile, mode + '.relaylock')
      await nativeDecision(c)
      await main(
        c,
        `(()=>{const {dialog}=process.mainModule.require('electron')
 dialog.showSaveDialog=async()=>({canceled:false,filePath:${JSON.stringify(key)}})
 dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(key)}]})
 return true})()`
      )
      assert.equal((await lock(mode)).value.mode, mode)
    }
    const point = await p.evaluate(() =>
      window.mailApi.storage.backup({ mode: 'snapshot', includeVectors: false })
    )
    assert.ok(point.ok)
    const restore = () =>
      p.evaluate(
        (id) => window.mailApi.storage.recover({ localId: id, scope: 'full' }),
        point.value.jobId
      )
    if (mode === 'standard') {
      await nativeDecision(c, 0)
      assert.equal((await restore()).error.code, 'CANCELLED')
      const a = await p.evaluate(() => window.mailApi.accounts.list())
      assert.notEqual(a.value[0].state, 'disconnected')
    }
    await p.waitForTimeout(800)
    await nativeDecision(c)
    const reloaded = p.waitForEvent('domcontentloaded').then(
      () => true,
      () => false
    )
    const result = await restore()
    console.log('restore', mode, result.ok ? 'ok' : result.error.code)
    assert.ok(result.ok)
    assert.ok(await reloaded)
    await p.locator('.letter').first().waitFor()
    assert.equal((await lock('status')).value.mode, mode)
    if (mode !== 'standard') {
      await main(c, "process.mainModule.require('electron').powerMonitor.emit('lock-screen')")
      await p.getByText('往来已锁定').waitFor()
      assert.ok(!(await p.evaluate(() => window.mailApi.accounts.list())).ok)
      await c.click('解锁往来')
      await p.locator('.letter').first().waitFor()
    }
    const accounts = await p.evaluate(() => window.mailApi.accounts.list())
    assert.ok(accounts.ok && accounts.value.length === 1 && accounts.value[0].state === 'disconnected')
    const network = await main(c, 'globalThis.externalRequests')
    assert.equal(network, 0)
    results.push({ mode, modePreserved: true, accountDisconnected: true, sessionHttpRequests: network })
  }
  await writeFile(process.argv[2], JSON.stringify(results, null, 2))
} finally {
  for (const f of cleanup) await f()
}
