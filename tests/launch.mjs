import { _electron as electron } from 'playwright-core'

export const executablePath = process.env.RELAY_TEST_BINARY
export function launch(profile, ...options) {
  return electron.launch({
    executablePath,
    chromiumSandbox: true,
    timeout: 20000,
    args: [
      // Linux CI uses Chromium's unprivileged user namespace sandbox.
      ...(process.platform === 'linux' ? ['--disable-setuid-sandbox'] : []),
      ...(executablePath ? [] : ['.']),
      '--user-data-dir=' + profile,
      ...options
    ]
  })
}
