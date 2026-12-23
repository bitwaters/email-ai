import { basename } from 'node:path'

// A completed test can leave a server listening. Node's per-test timeout no
// longer applies then. Fail only the affected file and let the others finish.
if (process.argv[1]?.endsWith('.test.mjs')) {
  setTimeout(() => {
    console.error('测试文件超过 12 分钟未退出', basename(process.argv[1]))
    process.exit(1)
  }, 12 * 60_000).unref()
}
