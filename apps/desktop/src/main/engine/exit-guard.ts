// Makes sure quitting ends the process, even when the app itself can't finish exiting.
//
// Seen on macOS: after the app's asynchronous file work stopped answering (see io-watchdog.ts),
// quitting got stuck inside Electron's own teardown, which waits for that file work to finish. The
// app sat "not responding" for a day until it was force quit. JavaScript can't run at that point,
// so the guard is a tiny separate process: it waits for the app to exit, ends it if it hasn't
// within the grace period, and, when asked, starts the app again afterwards.

import { spawn } from 'child_process'

export interface ExitGuardOptions {
  platform: NodeJS.Platform
  pid: number
  /** The app's own program (or Node itself, in tests); runs the helper on Windows. */
  program: string
  graceMs: number
  /** Start this program once the app has gone (used for the watchdog's quiet restart). */
  relaunch?: { file: string; args: string[] }
}

export const EXIT_GRACE_MS = 20_000

const POSIX_SCRIPT = [
  'pid=$1; n=$2; shift 2',
  'while [ "$n" -gt 0 ] && kill -0 "$pid" 2>/dev/null; do sleep 1; n=$((n-1)); done',
  'kill -9 "$pid" 2>/dev/null',
  'n=10; while [ "$n" -gt 0 ] && kill -0 "$pid" 2>/dev/null; do sleep 1; n=$((n-1)); done',
  '[ "$#" -gt 0 ] && exec "$@"',
  'exit 0'
].join('\n')

/**
 * The same steps for Windows, run by the app's own program acting as plain Node. (PowerShell can't
 * do it: it exits at once when started detached and without a console, so the helper never ran.)
 * Arguments: pid, grace in ms, then the program to start again and its arguments.
 */
const NODE_SCRIPT = [
  'const [pid, grace, file, ...args] = process.argv.slice(1);',
  'const id = Number(pid);',
  'const alive = () => { try { process.kill(id, 0); return true } catch (e) { return e.code === "EPERM" } };',
  'const gone = async (ms) => { const end = Date.now() + ms; while (alive() && Date.now() < end) await new Promise((r) => setTimeout(r, 200)); };',
  '(async () => {',
  '  await gone(Number(grace));',
  '  if (alive()) { try { process.kill(id, "SIGKILL") } catch {} await gone(10000); }',
  '  if (!file) return;',
  '  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;',
  '  require("child_process").spawn(file, args, { detached: true, stdio: "ignore", env }).unref();',
  '})();'
].join('\n')

/** The helper to start. App values are always arguments to the script, never part of it. */
export function exitGuardCommand(options: ExitGuardOptions): {
  file: string
  args: string[]
  env: Record<string, string>
} {
  const seconds = Math.max(1, Math.ceil(options.graceMs / 1000))
  const pid = Math.trunc(options.pid)
  const relaunch = options.relaunch ? [options.relaunch.file, ...options.relaunch.args] : []
  if (options.platform === 'win32') {
    return {
      file: options.program,
      args: ['-e', NODE_SCRIPT, String(pid), String(seconds * 1000), ...relaunch],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    }
  }
  return {
    file: '/bin/sh',
    args: ['-c', POSIX_SCRIPT, 'exit-guard', String(pid), String(seconds), ...relaunch],
    env: {}
  }
}

/** Starts the helper so that it outlives this process. Throws when it can't be started. */
export function startExitGuard(options: ExitGuardOptions): void {
  const { file, args, env } = exitGuardCommand(options)
  const helper = spawn(file, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, ...env }
  })
  // A helper that can't start is reported as an event; quitting goes ahead without it.
  helper.on('error', () => undefined)
  helper.unref()
}
