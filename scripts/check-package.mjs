import { readFileSync, readdirSync } from 'node:fs'
import { join, sep } from 'node:path'
import { extractFile, listPackage } from '@electron/asar'
import assert from 'node:assert/strict'
const archive = process.argv[2]
if (!archive) throw Error('请指定打包生成的 app.asar 路径')
let count = 0
const packed = new Set(listPackage(archive).filter((name) => name.startsWith(sep + 'out' + sep)))
function verify(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = join(dir, entry.name)
    assert.ok(packed.delete(sep + name), name + ' 未打包')
    if (entry.isDirectory()) {
      verify(name)
      continue
    }
    assert.ok(extractFile(archive, name).equals(readFileSync(name)), name + ' 与构建产物不一致')
    count++
  }
}
verify('out')
assert.ok(count > 0, '构建目录为空')
assert.equal(packed.size, 0, '安装包中存在本次构建以外的旧文件')
console.log(count + ' 个打包文件与构建产物逐一匹配')
