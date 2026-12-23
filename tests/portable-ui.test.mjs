import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdir, readdir, writeFile, readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { writeApp } from './write-app.mjs'
import { main } from './native-decision.mjs'
import { secureLaunch } from './secure-launch.mjs'

async function picker(c, { open = [], save = [], decisions = [] }) {
  await main(
    c,
    `(()=>{
 const {dialog}=process.mainModule.require('electron')
 const open=${JSON.stringify(open)},save=${JSON.stringify(save)},answers=${JSON.stringify(decisions)}
 dialog.showOpenDialog=async()=>open.length?{canceled:false,filePaths:[open.shift()]}:{canceled:true,filePaths:[]}
 dialog.showSaveDialog=async()=>save.length?{canceled:false,filePath:save.shift()}:{canceled:true}
 dialog.showMessageBox=async()=>({response:answers.shift()??0})
 })()`
  )
}
const power = (c, event) =>
  main(c, `process.mainModule.require('electron').powerMonitor.emit('${event}')`)
const workers = (c) =>
  main(
    c,
    `process.mainModule.require('electron').app.getAppMetrics().filter(x=>x.name==='Relay Mail').length`
  )
const control = (p, x) => p.evaluate((input) => window.mailApi.storage.lock(input), x)
test(
  '6.3a–c 受控文件选择，独立迁移包，空白与损坏目录均可恢复；原目录不覆盖',
  { timeout: 90000 },
  async (t) => {
    const c = await writeApp(t, '--inspect=0')
    const dir = join(c.profile, 'disk'),
      file = join(c.profile, 'export.relaykey')
    await mkdir(dir)
    await picker(c, { open: [dir], save: [file] })
    await c.click('设置')
    await c.click('隐私与安全')
    await c.page.locator('summary').filter({ hasText: '外部备份与换机' }).click()
    await c.page.getByText('正在检查备份目录…').waitFor({ state: 'hidden' })
    await c.click('导出迁移包')
    await c.page.getByText(/迁移目录已校验/).waitFor({ timeout: 12000 })
    if (process.env.RELAY_BACKUP_SCREENSHOT)
      await c.page.screenshot({ path: process.env.RELAY_BACKUP_SCREENSHOT })
    const folder = join(dir, (await readdir(dir))[0])
    assert.equal((await readFile(file)).length, 32)
    const target = join(c.profile, 'new-device')
    for (const damaged of [false, true]) {
      if (damaged) {
        const name = await readFile(join(target, 'current-profile'), 'utf8')
        await writeFile(join(target, name, 'core.db'), 'corrupt')
      }
      const fresh = await secureLaunch(target, '--inspect=0')
      try {
        const p = fresh.page
        await p.getByRole('button', { name: '从备份恢复' }).waitFor()
        if (damaged) await p.getByRole('button', { name: '重新连接' }).waitFor()
        else await p.getByText('添加第一个邮箱').waitFor()
        await picker(fresh, { open: [folder, file], decisions: [1] })
        await p.getByRole('button', { name: '从备份恢复' }).click()
        await p.locator('.letter').first().waitFor({ timeout: 12000 })
        const a = await p.evaluate(() => window.mailApi.accounts.list())
        assert.ok(a.ok && a.value[0].state === 'disconnected')
        assert.ok((await readFile(join(target, 'current-profile'), 'utf8')).length === 36)
      } finally {
        await fresh.close()
      }
    }
  }
)
test(
  '6.3d 标准自动解锁，隐私锁保留收信进程，高安全释放，错钥、锁屏及重新解锁',
  { timeout: 70000 },
  async (t) => {
    const c = await writeApp(t, '--inspect=0')
    const p = c.page
    assert.deepEqual((await control(p, 'status')).value, { mode: 'standard', locked: false })
    await power(c, 'lock-screen')
    assert.equal((await control(p, 'status')).value.locked, false)
    const wrong = join(c.profile, 'wrong.relaylock')
    await writeFile(wrong, randomBytes(32))
    for (const mode of ['privacy', 'high']) {
      const key = join(c.profile, mode + '.relaylock')
      await picker(c, { save: [key], decisions: [1] })
      assert.equal((await control(p, mode)).value.mode, mode)
      assert.equal(await workers(c), 1)
      await power(c, 'lock-screen')
      await p.getByText('往来已锁定').waitFor({ timeout: 8000 })
      assert.equal(await workers(c), mode === 'high' ? 0 : 1)
      assert.equal((await p.evaluate(() => window.mailApi.accounts.list())).ok, false)
      assert.equal(await p.locator('iframe').count(), 0)
      await picker(c, { open: [wrong, key] })
      await c.click('解锁往来')
      await p.getByText('请使用对应的应用解锁文件').waitFor()
      assert.equal((await control(p, 'status')).value.locked, true)
      await c.click('解锁往来')
      await p.locator('.letter').first().waitFor({ timeout: 8000 })
    }
  }
)
