import assert from 'node:assert/strict'

// otool -L includes a dylib's own LC_ID_DYLIB before its dependencies.
// Only discard that row when otool -D independently identifies it.
export function checkMacLibraries(listing, identity) {
  const rows = listing
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
  if (identity !== undefined) {
    const ids = identity.trim().split(/\r?\n/).slice(1)
    assert.equal(ids.length, 1)
    const id = ids[0].trim()
    assert.ok(id && rows[0]?.startsWith(id + ' (compatibility version '), '动态库标识不一致')
    rows.shift()
  }
  assert.ok(rows.length > 0, '缺少动态链接检查结果')
  for (const row of rows) assert.match(row, /^\/(usr\/lib|System\/Library)\//)
}
