import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkMacLibraries } from '../scripts/check-mac-libraries.mjs'
import { waitForWindowsState } from '../src/main/windows-state.ts'
import { failureCode, probeFailure } from '../src/shared/storage-probe.ts'

test('T0-07 Windows 首次保护前等待系统状态持久化，缺失或损坏时不创建替代资料', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'relay-state-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'Local State')
  await assert.rejects(waitForWindowsState(dir, 0), /^Error: LOCKED$/)
  assert.deepEqual(await readdir(dir), [])
  for (const invalid of ['{', '{}', '{"os_crypt":{"encrypted_key":""}}']) {
    await writeFile(file, invalid)
    await assert.rejects(waitForWindowsState(dir, 0), /^Error: LOCKED$/)
  }
  await rm(file)
  const pending = waitForWindowsState(dir, 2000)
  await writeFile(file, '{"os_crypt":{"encrypted_key":"synthetic"}}')
  await pending
  await waitForWindowsState(dir, 0)
  assert.deepEqual(await readdir(dir), ['Local State'])
})

test('T0-07 仅忽略经独立核对的 dylib 自身标识，保留所有依赖检查', () => {
  const id = 'vec0.dylib:\ndist/vec0.dylib'
  const header = 'vec0.dylib:\n\tdist/vec0.dylib (compatibility version 0.0.0, current version 0.0.0)'
  const system = '\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1.0.0)'
  const external = '\n\t/opt/homebrew/opt/openssl@3/lib/libcrypto.3.dylib'
  checkMacLibraries(header + system, id)
  checkMacLibraries('addon.node:' + system)
  assert.throws(() => checkMacLibraries(header + system, 'vec0.dylib:\nother.dylib'))
  assert.throws(() => checkMacLibraries(header, id))
  assert.throws(() => checkMacLibraries(header + system + external, id))
  assert.throws(() => checkMacLibraries(header + system + '\n\tdist/vec0.dylib', id))
  assert.throws(() => checkMacLibraries('addon.node:' + external + system))
})

test('T0-07 存储探针仅允许固定步骤和错误码，不转发路径、原始异常或额外字段', () => {
  const error = Object.assign(Error('private path or content'), { code: 'ERR_DLOPEN_FAILED' })
  assert.equal(failureCode(error), 'ERR_DLOPEN_FAILED')
  assert.equal(failureCode(Error('LOCKED')), 'LOCKED')
  assert.equal(failureCode(Error('private path or content')), 'UNKNOWN')
  const failure = { stage: 'open', reason: failureCode(error) }
  assert.ok(probeFailure.safeParse(failure).success)
  assert.equal(probeFailure.safeParse({ ...failure, message: error.message }).success, false)
  assert.equal(probeFailure.safeParse({ ...failure, reason: error.message }).success, false)
})
