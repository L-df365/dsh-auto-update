// Run a one-shot task detached from the DSH web process.
//
// Why: the updater triggers a web restart as part of its flow. If the updater
// were a child of DSH, that restart could kill it mid-run. OS-level isolation
// is preferred when available; a plain detached process is the portable
// fallback (idempotency is guaranteed by the boot marker, not by cgroups).
//
// No platform is required: Linux uses systemd-run when present, macOS and
// Windows use Node's own detached spawn.

import { spawn } from 'node:child_process'
import { busEnv, recordSelfLaunch } from './supervisor.mjs'

const IS_WIN = process.platform === 'win32'

/** Launch `node ...args` detached. Returns the method used (best effort). */
export function spawnDetached(args, description = 'DSH version manager task') {
  // Capture how WE were launched from inside DSH — this is the portable
  // replacement for scraping /proc/<pid> from a different PID namespace.
  try { recordSelfLaunch().catch(() => {}) } catch {}

  const node = process.execPath
  const plain = () => {
    try {
      const c = spawn(node, args, {
        detached: !IS_WIN,
        stdio: 'ignore',
        windowsHide: IS_WIN,
        env: { ...process.env },
      })
      c.unref()
    } catch {}
    return { method: 'plain' }
  }

  if (process.platform === 'linux') {
    let started = false
    try {
      const c = spawn('systemd-run', [
        '--user', '--collect',
        `--property=Description=${description}`,
        node, ...args,
      ], { detached: true, stdio: 'ignore', env: busEnv() })
      // `spawn` reports a missing binary via an async 'error' event, not a
      // thrown exception — fall back only when that actually happens.
      c.once('error', () => { if (!started) plain() })
      c.once('spawn', () => { started = true })
      c.unref()
      return { method: 'systemd' }
    } catch {
      return plain()
    }
  }

  return plain()
}

export { busEnv }
