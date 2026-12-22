import { spawn } from 'child_process'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { startExitGuard } from '../../src/main/engine/exit-guard'

// The Windows quit helper is the app's own program acting as Node, so it has to work in the
// packaged and installed app, not only under Node. Uses the build under test (E2E_EXECUTABLE).
const program =
  process.env['E2E_EXECUTABLE'] ||
  (createRequire(join(process.cwd(), 'package.json'))('electron') as string)

test('the quit helper runs from the app, ends a stuck process and starts a program', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'asset library guard '))
  const marker = join(dir, 'restarted')
  const stuck = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const ended = new Promise((resolve) => stuck.once('exit', resolve))
  try {
    startExitGuard({
      platform: 'win32',
      pid: stuck.pid as number,
      program,
      graceMs: 1_000,
      relaunch: {
        file: process.execPath,
        // Also checks that the restarted program isn't told to act as plain Node.
        args: [
          '-e',
          'if (!process.env.ELECTRON_RUN_AS_NODE) require("fs").writeFileSync(process.argv[1], "yes")',
          marker
        ]
      }
    })
    await ended
    await expect.poll(() => existsSync(marker), { timeout: 15_000 }).toBe(true)
  } finally {
    stuck.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
