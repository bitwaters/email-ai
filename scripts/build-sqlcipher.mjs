import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const flags = [
  'SQLITE_HAS_CODEC',
  'SQLITE_TEMP_STORE=2',
  'SQLITE_ENABLE_FTS5',
  'SQLITE_EXTRA_INIT=sqlcipher_extra_init',
  'SQLITE_EXTRA_SHUTDOWN=sqlcipher_extra_shutdown',
  'SQLCIPHER_CRYPTO_OPENSSL',
  'HAVE_STDINT_H=1'
]
const env = { ...process.env, npm_config_loglevel: 'warn' }
if (process.platform === 'win32') {
  if (!env.OPENSSL_ROOT_DIR) throw new Error('请配置 OPENSSL_ROOT_DIR 指向 OpenSSL 3')
  const bin = resolve(env.OPENSSL_ROOT_DIR, 'bin')
  // Node itself needs this DLL for the build probe. Installed probes strip this path.
  process.env.PATH = bin + ';' + process.env.PATH
  const crypto = readdirSync(bin).find((file) => /^libcrypto-3.*\.dll$/i.test(file))
  if (!crypto) throw new Error('OpenSSL 3 DLL missing')
  mkdirSync('native-runtime', { recursive: true })
  copyFileSync(resolve(bin, crypto), resolve('native-runtime', crypto))
  env.CL = flags.map((f) => '/D' + f).join(' ') + ' /I"' + env.OPENSSL_ROOT_DIR + '\\include"'
  env.LINK = '/LIBPATH:"' + env.OPENSSL_ROOT_DIR + '\\lib" libcrypto.lib'
} else {
  const prefix =
    process.platform === 'darwin'
      ? execFileSync('brew', ['--prefix', 'openssl@3'], { encoding: 'utf8' }).trim()
      : ''
  env.CFLAGS = env.CXXFLAGS =
    flags.map((f) => '-D' + f).join(' ') + (prefix ? ' -I' + prefix + '/include' : '')
  env.LDFLAGS = prefix ? prefix + '/lib/libcrypto.a' : '-Wl,--no-as-needed -lcrypto'
}
// better-sqlite3 13 uses Node-API 10. Always replace the stock SQLite prebuild.
execFileSync(
  process.execPath,
  [
    require.resolve('node-gyp/bin/node-gyp.js'),
    'rebuild',
    '--release',
    '--force_build=1',
    '--sqlite3=' +
      resolve('node_modules/electron-better-sqlite3-sqlcipher/vendor/sqlcipher-amalgamation')
  ],
  { cwd: resolve('node_modules/better-sqlite3'), env, stdio: 'inherit' }
)
const db = require('better-sqlite3')(':memory:')
if (!db.pragma('cipher_version', { simple: true })) throw new Error('SQLCipher 未加载')
db.exec('CREATE VIRTUAL TABLE probe USING fts5(content)')
console.log('SQLCipher', db.pragma('cipher_version', { simple: true }), 'FTS5 OK')
db.close()
