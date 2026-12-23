import { spawnSync } from 'node:child_process'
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
// Keep the two runs independent. A failed drag case must not hide other
// platform failures, and a passing second run must not clear the first failure.
for (const args of [[join('tests', drag)], ['--test-concurrency=3', ...remaining]]) {
  // TAP prints failure details immediately, even if another file hangs.
  // Bound each file independently so a leaked handle cannot consume the CI job.
  const result = spawnSync(
    process.execPath,
    ['--test', '--import', './scripts/test-deadline.mjs', '--test-reporter=tap', ...args],
    { stdio: 'inherit' }
  )
  if (result.error) throw result.error
  if (result.status !== 0) process.exitCode = 1
}
