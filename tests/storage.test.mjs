import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import electron from 'electron'
import manifest from '../package.json' with { type: 'json' }
import { executablePath } from './launch.mjs'

function run(profile, ...args) {
  const result = spawnSync(
    executablePath || electron,
    [
      ...(executablePath ? [] : ['.']),
      ...(process.platform === 'linux' ? ['--disable-setuid-sandbox'] : []),
      '--user-data-dir=' + profile,
      '--relay-verify-storage',
      ...args
    ],
    {
      encoding: 'utf8',
      timeout: 35000,
      // The installed app must carry libcrypto independently of vcpkg on PATH.
      env:
        executablePath && process.platform === 'win32'
          ? {
              ...Object.fromEntries(
                Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'path')
              ),
              PATH: join(process.env.SystemRoot, 'System32') + ';' + process.env.SystemRoot
            }
          : process.env
    }
  )
  if (result.error) throw result.error
  if (result.status === 1) {
    const code = result.stderr.match(/^RELAY_PROBE [a-z-]+(?: [A-Z_0-9-]+)?\r?$/m)?.[0]?.trim()
    const files = ['protected-key', 'core.db', 'objects', 'vector.db', 'search.db']
      .filter((file) => existsSync(join(profile, 'phase-0', file)))
    console.log(code ?? 'RELAY_PROBE no-report', files.join(','))
  }
  return result
}

function evidence(result) {
  assert.equal(result.status, 0, '系统存储或数据库验证未通过')
  const line = result.stdout.split(/\r?\n/).find((line) => line.startsWith('RELAY_STORAGE '))
  assert.ok(line, '缺少原生环境验证记录')
  const report = JSON.parse(line.slice('RELAY_STORAGE '.length))
  assert.equal(report.platform, process.platform)
  assert.equal(report.arch, process.arch)
  assert.equal(report.version, manifest.version)
  assert.equal(report.electron, manifest.devDependencies.electron)
  assert.equal(report.packaged, Boolean(executablePath))
  if (process.platform !== 'linux') assert.equal(report.backend, process.platform)
  assert.equal(report.sqlcipher, '4.20.0 community')
  assert.equal(report.sqlite, '3.54.1')
  assert.equal(report.id, 'notice-0412')
  assert.equal(report.fts5, report.id)
  assert.equal(report.exact, report.id)
  assert.match(report.digest, /^[a-f0-9]{64}$/)
  return report
}

test('系统密钥保护的 SQLCipher 核心库和索引重启后找到原信', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-storage-'))
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5 }))
  const samples = []
  function read(created, vector = true) {
    const report = evidence(run(profile))
    assert.equal(report.created, created)
    assert.deepEqual(report.vector, vector ? { version: 'v0.1.9', id: report.id, distance: 0 } : null)
    samples.push(report)
    t.diagnostic(JSON.stringify(report))
    return report.digest
  }
  const digest = read(true)
  for (const file of ['core.db', 'search.db', 'vector.db']) {
    const data = await readFile(join(profile, 'phase-0', file))
    assert.ok(data.length >= 4096)
    assert.ok(!data.includes(Buffer.from('SQLite format 3')))
    assert.ok(!data.includes(Buffer.from('INV-2026-0412')))
  }
  assert.equal(read(false), digest)
  const path = join(profile, 'phase-0', 'vector.db')
  await rename(path, path + '.disabled')
  assert.equal(read(false, false), digest)
  await rename(path + '.disabled', path)
  assert.equal(read(false), digest)
  if (process.env.RELAY_STORAGE_EVIDENCE) {
    assert.ok(executablePath)
    await writeFile(process.env.RELAY_STORAGE_EVIDENCE, JSON.stringify(samples), { flag: 'wx' })
  }
})

test('密钥缺失、拒绝、错误时不改原库，附件损坏不能通过校验', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-keys-'))
  const other = await mkdtemp(join(tmpdir(), 'relay-wrong-'))
  t.after(() =>
    Promise.all([profile, other].map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })))
  )
  const dir = join(profile, 'phase-0')
  const keyFile = join(dir, 'protected-key')
  assert.equal(run(profile).status, 0)
  assert.equal(run(other).status, 0)
  const objects = await readdir(join(dir, 'objects'))
  assert.equal(objects.length, 1)
  assert.doesNotMatch(objects[0], /\.part$/)
  const file = join(dir, 'objects', objects[0])
  const saved = await readFile(file)
  assert.equal(saved.includes(Buffer.from('签收单')), false)
  const snapshot = () =>
    Promise.all(
      ['core.db', 'search.db', 'vector.db'].map((f) => readFile(join(dir, f))).concat(readFile(file))
    )
  const original = await snapshot()
  const key = await readFile(keyFile)
  await rename(keyFile, keyFile + '.missing')
  assert.equal(run(profile).status, 2)
  await assert.rejects(readFile(keyFile), { code: 'ENOENT' })
  assert.ok((await snapshot()).every((data, i) => data.equals(original[i])))
  await rename(keyFile + '.missing', keyFile)
  assert.equal(run(profile, '--relay-deny-unlock').status, 2)
  assert.ok((await snapshot()).every((data, i) => data.equals(original[i])))
  if (process.platform === 'linux') assert.equal(run(profile, '--password-store=basic').status, 2)
  await writeFile(keyFile, await readFile(join(other, 'phase-0', 'protected-key')))
  assert.ok([1, 2].includes(run(profile).status))
  assert.ok((await snapshot()).every((data, i) => data.equals(original[i])))
  await writeFile(keyFile, key)
  await writeFile(file, saved.subarray(0, saved.length - 1))
  assert.equal(run(profile).status, 1)
  await writeFile(file, saved)
  assert.equal(run(profile).status, 0)
})

test('唯一标记在三库、WAL、临时和正式对象、缓存与脱敏诊断均不可见', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-scan-'))
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5 }))
  const marker = crypto.randomUUID().replaceAll('-', '')
  const result = run(profile, '--relay-test-marker=' + marker)
  assert.equal(result.status, 0)
  assert.ok(evidence(result).vector)
  // Technical diagnostics are limited to the backend, vector status and synthetic digest.
  await writeFile(join(profile, 'diagnostic.txt'), result.stdout)
  function matches(data) {
    return data.includes(marker) || data.includes(Buffer.from(marker, 'utf16le'))
  }
  assert.ok(matches(Buffer.from('test ' + marker)))
  assert.ok(matches(Buffer.from(marker, 'utf16le')))
  assert.equal(matches(Buffer.from(result.stderr)), false)
  const counts = { core: 0, search: 0, vector: 0, objects: 0, diagnostics: 0, other: 0 }
  for (const file of await readdir(profile, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue
    const path = join(file.parentPath, file.name)
    const section =
      file.name === 'diagnostic.txt'
        ? 'diagnostics'
        : file.parentPath.endsWith('objects')
          ? 'objects'
          : ['core', 'search', 'vector'].find((name) => file.name === name + '.db') || 'other'
    counts[section]++
    assert.equal(matches(await readFile(path)), false, section)
  }
  for (const key of ['core', 'search', 'vector', 'objects', 'diagnostics']) assert.ok(counts[key] > 0)
  t.diagnostic(JSON.stringify(counts) + ' WAL=3 part=1 hits=0')
})
