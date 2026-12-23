import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { machine, release, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { getLoadablePath } from 'sqlite-vec'
import manifest from '../package.json' with { type: 'json' }

const target = process.platform + '-' + process.arch
const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const control = target === 'linux-x64'
const requested = process.argv[2]
assert.equal(requested, target, '请指定与原生主机一致的目标系统和架构')
assert.ok(['win32-x64', 'darwin-arm64', 'darwin-x64', 'linux-x64'].includes(target))
assert.equal(process.versions.node, manifest.engines.node)
const run = (cmd, args, options) => execFileSync(cmd, args, { stdio: 'inherit', ...options })
const output = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim()
if (mac) {
  assert.notEqual(output('sysctl', ['-in', 'sysctl.proc_translated']), '1', '请使用原生 Node')
}
if (windows) assert.match(machine(), /^(x86_64|amd64|x64)$/i)
async function sha(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

const name = control
  ? 'relay-mail-' + manifest.version + '.zip'
  : 'Relay-' + manifest.version + '-' + process.arch + (mac ? '.dmg' : '.exe')
const installer = resolve('release', name)
const installerSha = await sha(installer)
const work = mkdtempSync(join(tmpdir(), 'relay-install-'))
const dest = join(work, 'Relay')
let binary
if (mac) {
  const mount = join(work, 'dmg')
  run('hdiutil', ['attach', installer, '-readonly', '-nobrowse', '-mountpoint', mount])
  try {
    run('ditto', [join(mount, 'Relay.app'), dest + '.app'])
  } finally {
    run('hdiutil', ['detach', mount])
  }
  binary = join(dest + '.app', 'Contents', 'MacOS', 'Relay')
} else if (windows) {
  // NSIS requires /D to be last, absolute and unquoted, even if it contains spaces.
  run(installer, ['/S', '/D=' + dest], { windowsVerbatimArguments: true })
  binary = join(dest, 'Relay.exe')
} else {
  run('unzip', ['-q', installer, '-d', dest])
  binary = join(dest, 'relay-mail')
}
const resources = mac ? join(dirname(binary), '..', 'Resources') : join(dest, 'resources')
const archive = join(resources, 'app.asar')
run(process.execPath, ['scripts/check-package.mjs', archive])
const modules = join(archive + '.unpacked', 'node_modules')
const addon = join(modules, 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node')
const sourceVector = getLoadablePath()
const vector = join(modules, basename(dirname(sourceVector)), basename(sourceVector))
assert.equal(await sha(vector), await sha(sourceVector), '安装的向量扩展与锁定依赖不一致')
let crypto
if (mac) {
  for (const file of [addon, vector]) {
    const libraries = output('otool', ['-L', file]).split('\n').slice(1)
    assert.ok(libraries.length > 0)
    for (const lib of libraries) assert.match(lib.trim(), /^\/(usr\/lib|System\/Library)\//)
  }
  crypto = 'static libcrypto'
} else if (windows) {
  const dlls = readdirSync(dest).filter((file) => /^libcrypto-3.*\.dll$/i.test(file))
  assert.equal(dlls.length, 1)
  const hash = await sha(join(dest, dlls[0]))
  assert.equal(hash, await sha(join('native-runtime', dlls[0])))
  crypto = { name: dlls[0], sha256: hash }
}

const samples = join(work, 'storage.json')
const env = { ...process.env, RELAY_TEST_BINARY: binary }
run(
  process.execPath,
  ['--test', '--test-concurrency=1', 'tests/desktop.test.mjs', 'tests/storage.test.mjs'],
  { env: { ...env, RELAY_STORAGE_EVIDENCE: samples } }
)
const storage = JSON.parse(readFileSync(samples, 'utf8'))
assert.equal(storage.length, 4)
assert.equal(await sha(installer), installerSha)
const report = {
  scope: control ? 'linux-control' : 'T0-07',
  installedTests: ['desktop.test.mjs', 'storage.test.mjs'],
  regression: process.argv.includes('--full') ? 'pending' : 'not-run',
  origin: process.env.GITHUB_ACTIONS === 'true' ? 'actions' : 'local',
  commit: process.env.GITHUB_SHA,
  run: process.env.GITHUB_RUN_ID,
  attempt: process.env.GITHUB_RUN_ATTEMPT,
  time: new Date().toISOString(),
  target,
  osRelease: release(),
  node: process.versions.node,
  installer: { name, sha256: installerSha },
  lockSha256: await sha('package-lock.json'),
  binarySha256: await sha(binary),
  asarSha256: await sha(archive),
  unpacked: { sqlcipherSha256: await sha(addon), vectorSha256: await sha(vector), crypto },
  storage
}
const file = join('release', 'verification-' + target + '-' + Date.now() + '.json')
const record = () => writeFileSync(file, JSON.stringify(report, null, 2) + '\n')
record()
console.log('安装验证记录', file)
console.log('安装位置', binary)
if (process.argv.includes('--full')) {
  try {
    run(process.execPath, ['scripts/regression.mjs', '--after-install-tests'], { env })
    report.regression = 'passed'
  } catch (error) {
    report.regression = 'failed'
    throw error
  } finally {
    record()
  }
}
