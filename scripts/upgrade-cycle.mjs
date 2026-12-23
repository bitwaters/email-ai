// The old program receives only the verified pre-migration snapshot and a copy
// of the disposable test profile's OS envelope, never the migrated live data.
import { mkdtemp, rm, readdir, copyFile, mkdir, cp, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { secureLaunch } from '../tests/secure-launch.mjs'
import { main, nativeDecision } from '../tests/native-decision.mjs'
const old = process.env.RELAY_PREVIOUS_VERSION ?? '0.5.0'
const fresh = process.argv[2] !== 'rollback'
async function read(profile, version) {
  const app = await secureLaunch(profile, '--inspect=0')
  try {
    assert.equal(await main(app, "process.mainModule.require('electron').app.getVersion()"), version)
    const p = app.page
    await p.locator('.letter').first().waitFor({ timeout: 30000 })
    await p.getByRole('button', { name: '草稿', exact: true }).click()
    const drafts = await p.evaluate(() => window.mailApi.composer.list({}))
    console.log('visible drafts', version, drafts.ok ? drafts.value.items.length : drafts.error.code)
    await p.getByRole('button', { name: /升级保留校对稿/ }).click()
    assert.equal(await p.locator('.rich-host .tiptap').innerText(), 'R3 有效，R4 未批准')
    await p.getByRole('button', { name: '关闭编辑器', exact: true }).click()
    if (version === '0.8.0') {
      const list = await p.evaluate(() => window.mailApi.storage.backups())
      assert.ok(list.ok && list.value[0].verified)
      await nativeDecision(app)
      const restore = await p.evaluate(
        (localId) => window.mailApi.storage.recover({ localId, scope: 'full' }),
        list.value[0].id
      )
      assert.ok(restore.ok, restore.error?.code)
      await p.waitForFunction(async () => {
        const a = await window.mailApi.accounts.list()
        return a.ok && a.value[0].state === 'disconnected'
      })
      const saved = await p.evaluate(() => window.mailApi.composer.list({}))
      assert.equal(saved.value.items.length, 1)
    }
  } finally {
    await app.close()
  }
}
if (!fresh) await read(process.argv[3], old)
else {
  const profile = await mkdtemp(join(tmpdir(), 'relay-cycle-'))
  const live = join(profile, 'simulated')
  const rollback = join(profile, 'rollback')
  const output = join(rollback, 'simulated')
  function run(script, action, dir) {
    const result = spawnSync(process.execPath, [script, action, dir], {
      timeout: 70000,
      env: {
        ...process.env,
        RELAY_PREVIOUS_VERSION: old,
        RELAY_SEED_BACKUP: 'yes',
        RELAY_TEST_BINARY: process.env.RELAY_PREVIOUS_BINARY
      }
    })
    assert.equal(result.status, 0, result.stderr.toString())
  }
  try {
    run('scripts/desktop-soak.mjs', 'seed', profile)
    await read(profile, '0.8.0')
    if (old === '0.7.0') {
      await writeFile(
        process.argv[2],
        JSON.stringify({
          previous: old,
          version: '0.8.0',
          schema: [16, 16],
          restoredLocalSnapshot: true
        })
      )
    } else {
      const candidates = (await readdir(live)).filter((n) => n.startsWith('upgrade-'))
      assert.equal(candidates.length, 1)
      const snapshot = join(live, candidates[0])
      for (const marker of ['v16.ok', 'applied'])
        assert.ok((await stat(join(snapshot, marker))).isFile())
      await mkdir(output, { recursive: true, mode: 0o700 })
      await copyFile(join(live, 'protected-key'), join(output, 'protected-key'))
      await copyFile(join(snapshot, 'core.db'), join(output, 'core.db'))
      if ((await readdir(snapshot)).includes('objects'))
        await cp(join(snapshot, 'objects'), join(output, 'objects'), { recursive: true })
      run(fileURLToPath(import.meta.url), 'rollback', rollback)
      await writeFile(
        process.argv[2],
        JSON.stringify({
          previous: old,
          version: '0.8.0',
          schema: [15, 16],
          checkedSnapshot: true,
          migratedDraft: true,
          rollbackDraft: true,
          restoredLocalSnapshot: true
        })
      )
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  }
}
