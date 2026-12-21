// Per-version update logs.
//
// Two different writers, deliberately separated:
//   - The boot/update script GROWS these logs (it is the authoritative record).
//   - The settings-page plugin only READS them to show a failure hint, and
//     PRUNES them by VERSION (not by file count): keep the newest N versions'
//     logs, delete the rest. Logs are named by DSH version, e.g. 0.3.0-rc.2.log.
//
// A log is appended once per apply attempt for a target version; repeated
// attempts to the same version share that version's log (that is why pruning
// is by version, not by run count).

import fsp from 'node:fs/promises'
import path from 'node:path'
import { LOG_DIR } from './config.mjs'
import { readJson, writeJson, cmpVerDesc, DRY } from './util.mjs'

const KEEP_FILE = path.join(LOG_DIR, '.keep')

function safeName(version) {
  return String(version).replace(/[^0-9A-Za-z.\-_]/g, '_') + '.log'
}

export async function appendLog(version, lines) {
  if (DRY) return
  await fsp.mkdir(LOG_DIR, { recursive: true })
  const file = path.join(LOG_DIR, safeName(version))
  const stamp = new Date().toISOString()
  const body = Array.isArray(lines) ? lines.join('\n') : String(lines)
  await fsp.appendFile(file, `\n===== ${stamp} =====\n${body}\n`)
}

/** List logs newest-version-first: [{ version, file, size, mtime, head }]. */
export async function listLogs() {
  let names = []
  try { names = await fsp.readdir(LOG_DIR) } catch { return [] }
  const out = []
  for (const name of names) {
    if (!name.endsWith('.log')) continue
    const version = name.slice(0, -4)
    try {
      const st = await fsp.stat(path.join(LOG_DIR, name))
      const text = await fsp.readFile(path.join(LOG_DIR, name), 'utf8')
      // Last section's first line is the most recent result marker.
      const sections = text.split('=====')
      const tail = sections[sections.length - 1]?.trim().split('\n').slice(0, 3).join(' ') || ''
      out.push({ version, file: name, size: st.size, mtime: st.mtimeMs, result: tail })
    } catch {}
  }
  out.sort((a, b) => cmpVerDesc(a.version, b.version))
  return out
}

export async function readLog(version) {
  try { return await fsp.readFile(path.join(LOG_DIR, safeName(version)), 'utf8') }
  catch { return '' }
}

export async function getLogKeep() {
  const v = await readJson(KEEP_FILE, null)
  const n = v && Number.isFinite(v.keep) ? Math.trunc(v.keep) : 5
  return Math.min(20, Math.max(1, n))
}

export async function setLogKeep(keep) {
  const n = Math.trunc(Number(keep))
  if (!Number.isFinite(n) || n < 1 || n > 20) throw new Error('日志保留版本数须在 1-20')
  await writeJson(KEEP_FILE, { keep: n })
}

/**
 * Prune logs by VERSION: keep the newest N version-logs, delete older ones.
 * Returns the list of deleted log file names.
 */
export async function pruneLogs(keep = null) {
  const n = keep ?? await getLogKeep()
  const logs = await listLogs()
  const toDelete = logs.slice(n)
  const deleted = []
  for (const entry of toDelete) {
    if (DRY) continue
    try { await fsp.unlink(path.join(LOG_DIR, entry.file)); deleted.push(entry.file) } catch {}
  }
  return deleted
}
