import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

// No other Electron window should take focus during a native pointer drag.
const drag = 'workspace.test.mjs'
const completed = new Set([drag])
if (process.argv.includes('--after-install-tests')) {
  if (!process.env.RELAY_TEST_BINARY) throw Error('缺少安装后的桌面程序')
  completed.add('desktop.test.mjs')
  completed.add('storage.test.mjs')
}
const remaining = readdirSync('tests')
  .filter((file) => file.endsWith('.test.mjs') && !completed.has(file))
  .map((file) => join('tests', file))
execFileSync(process.execPath, ['--test', join('tests', drag)], { stdio: 'inherit' })
execFileSync(process.execPath, ['--test', '--test-concurrency=3', ...remaining], {
  stdio: 'inherit'
})
