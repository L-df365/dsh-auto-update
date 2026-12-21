// Boot-time executor — the ONLY place a version swap runs.
//
// Every DSH start:
//   1. DETECT unconditionally — scan() probes the installed version, latest
//      DSH, every line's target version, and compares them. Detection is the
//      script's first job, never a setting.
//   2. Decide whether to APPLY. The selected line's strategy outranks the two
//      switches; switches only decide WHICH triggers are allowed:
//      a) explicit intent from the settings page -> always execute;
//      b) dshUpdate + pluginUpdate (全选 / original strategy) -> apply the line
//         when DSH target differs OR plugins lag behind the line's pins;
//      c) dshUpdate only -> apply ONLY when the DSH target differs; plugins are
//         refreshed as part of that DSH swap, but plugin-only drift is ignored.
//         EXCEPTION: on `full` (插件优先), DSH may not move until plugins are
//         aligned to the line's pins. applyLine therefore aligns plugins FIRST
//         even when pluginUpdate is off (strategy > switch). On DSH-first lines
//         (`dsh-latest` / `alpha`) alignment is ignored and DSH moves directly.
//      d) pluginUpdate only -> never touch DSH; refresh plugins to versions
//         compatible with the installed DSH (scan.currentPins);
//      e) neither -> detection only (refresh report, no swap).
//
// No cross-restart gate is needed: after a successful swap the restart re-runs
// boot, sees target == installed, and stops; a failed swap schedules no
// restart, so it cannot loop either.

import fsp from 'node:fs/promises'
import path from 'node:path'
import { PENDING_FILE, VM_HOME, LOCK_FILE, LOCK_TTL, DEFAULT_LINE } from './config.mjs'
import { readJson, writeJson, log } from './util.mjs'
import { getConfig } from './config-state.mjs'
import { applyLine, currentVersion, scan, switchVersion, pluginDrift } from './core.mjs'
import { previousVersion } from './backup.mjs'
import { pruneLogs } from './logs.mjs'
import { scheduleRestart } from './restart.mjs'

/** Execute one line (explicit pick or auto strategy). Reuses the boot scan.
 *  opts.onlyPlugins -> plugin-update mode: keep DSH, refresh plugins to opts.pins. */
async function executeLine(line, cfg, scanned, selectedVersion = null, opts = {}) {
  if (line === 'update') line = 'dsh-latest'   // legacy alias
  if (line === 'rollback' || line === 'backup') {
    // Legacy "previous version" intent (old settings pages / CLI). There is no
    // backup *line* anymore; restore by concrete version via history semantics.
    line = selectedVersion || await previousVersion()
    if (!line) throw new Error('没有可恢复的上一版本')
  }
  if (line === 'switch') line = selectedVersion || DEFAULT_LINE

  log(`boot: apply line=${line}`)
  try {
    const before = await currentVersion()
    const isVersion = !!line && /^\d/.test(line)
    const r = isVersion
      ? await switchVersion(line)
      : await applyLine(line, scanned, opts)
    const dshChanged = r.dshChanged ?? (!!r.changed && r.version !== before)
    const pluginsChanged = !!r.pluginsChanged
    const changed = dshChanged || pluginsChanged

    await pruneLogs(cfg.logKeep)

    if (changed) {
      log(dshChanged
        ? 'boot: version changed, restarting once to load it'
        : 'boot: plugins updated, restarting once to load them')
      await scheduleRestart(3000)
    }
    return { ran: true, action: line, ok: true, changed, dshChanged, pluginsChanged, version: r.version }
  } catch (e) {
    log(`boot failed: ${e?.stack || e}`)
    return { ran: true, action: line, ok: false, error: String(e?.message || e) }
  }
}

const TASK_FILE = path.join(VM_HOME, 'task.json')

function pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false
  try { process.kill(pid, 0); return true }
  catch (e) { return e && e.code === 'EPERM' } // exists but not signalable
}

/**
 * One boot executor at a time. The boot is detached from DSH and a restart
 * re-runs it, so two runs can overlap (e.g. manual restart during boot);
 * without a lock they would race on task.json / state / package installs.
 * 'wx' makes acquisition atomic; a stale lock (dead pid or > TTL) is taken
 * over. fs errors never block boot — the lock is best-effort, not a gate.
 */
async function acquireBootLock() {
  const me = { pid: process.pid, at: Date.now() }
  try {
    const fh = await fsp.open(LOCK_FILE, 'wx')
    try { await fh.writeFile(JSON.stringify(me)) } finally { await fh.close() }
    return true
  } catch (e) {
    if (e.code !== 'EEXIST') return true
  }
  const owner = await readJson(LOCK_FILE, null)
  const fresh = owner && (Date.now() - (owner.at || 0)) < LOCK_TTL
  if (owner && pidAlive(owner.pid) && fresh) return false
  // Stale or malformed lock — remove and try once more.
  try { await fsp.unlink(LOCK_FILE) } catch {}
  try {
    const fh = await fsp.open(LOCK_FILE, 'wx')
    try { await fh.writeFile(JSON.stringify(me)) } finally { await fh.close() }
    return true
  } catch { return true } // another contender won; proceed rather than deadlock
}

async function releaseBootLock() {
  try {
    const owner = await readJson(LOCK_FILE, null)
    if (owner && owner.pid === process.pid) await fsp.unlink(LOCK_FILE)
  } catch {}
}

export async function runBoot() {
  await fsp.mkdir(VM_HOME, { recursive: true })
  if (!await acquireBootLock()) {
    log('boot: another boot is still running, skip this one')
    return { ran: false, ok: true, action: 'boot', reason: 'another boot is running' }
  }
  try {
    await writeJson(TASK_FILE, {
      status: 'running', action: 'boot', log: ['启动检测/更新中…'], at: new Date().toISOString(),
    })
    let res
    try { res = await runBootInner() }
    catch (e) { res = { ran: true, ok: false, action: 'boot', error: String(e?.message || e) } }
    await writeJson(TASK_FILE, {
      status: res.ok === false ? 'failed' : 'done',
      action: res.action || 'boot',
      result: res,
      log: [res.ok === false
        ? `boot failed: ${res.error || 'unknown'}`
        : `boot: ${res.action}${res.reason ? ` (${res.reason})` : ''}`],
      at: new Date().toISOString(),
    })
    return res
  } finally {
    await releaseBootLock()
  }
}

async function runBootInner() {

  const pending = await readJson(PENDING_FILE, null)
  const wants = pending && (pending.line || pending.type) ? (pending.line || pending.type) : null
  const cfg = await getConfig()

  // 1) DETECT — always, no开关. Refresh scan.json so the settings page reads
  //    the freshest comparison even when nothing will be swapped.
  let scanned = null
  try {
    scanned = await scan()
    log('boot: detection done (installed / latest / targets compared)')
  } catch (e) {
    log(`boot detection failed: ${e?.message || e}`)
  }

  // 2a) Explicit pick from the settings page wins over everything else.
  if (wants) {
    await writeJson(PENDING_FILE, { line: null, clearedAt: new Date().toISOString() })
    return executeLine(wants, cfg, scanned, pending?.version || null)
  }

  const target = scanned?.lines?.[cfg.line]?.version || null
  const installed = await currentVersion()

  // 2b) Both switches off -> detection only. "Keep current" is expressed by
  //     turning both off, not by a separate line.
  if (!cfg.dshUpdate && !cfg.pluginUpdate) {
    return {
      ran: true, action: 'detect-only', changed: false,
      reason: 'auto updates off', detected: !!scanned, targetVersion: target,
    }
  }
  if (!scanned) {
    return { ran: true, action: 'detect-only', changed: false, reason: 'detection failed; skip auto update', detected: false }
  }

  // 2c) Plugin-update only -> never change DSH. Refresh plugins to versions
  //     compatible with the CURRENTLY installed DSH (scan.currentPins).
  if (!cfg.dshUpdate && cfg.pluginUpdate) {
    const curPins = scanned.currentPins || {}
    const drift = await pluginDrift(curPins)
    if (!drift.length) {
      return {
        ran: true, action: 'detect-only', changed: false,
        reason: 'plugins already compatible with installed DSH', detected: true,
      }
    }
    return executeLine(cfg.line, cfg, scanned, null, { onlyPlugins: true, pins: curPins })
  }

  // From here DSH updates are enabled -> a target version is required.
  if (!target) {
    return { ran: true, action: 'detect-only', changed: false, reason: `no target for line ${cfg.line}`, detected: true }
  }

  // 2d) DSH-update only -> act ONLY when the DSH version actually differs.
  //     Plugins are refreshed as part of that swap, but plugin-only drift
  //     (DSH already at target) is deliberately ignored — that is what the
  //     separate "plugin update" switch would be for.
  //     Strategy override: `full` is 插件优先, so applyLine aligns plugins to
  //     the target pins BEFORE swapping DSH even when pluginUpdate is off —
  //     the original strategy outranks the switch. DSH-first lines
  //     (`dsh-latest` / `alpha`) ignore alignment and swap DSH directly.
  if (cfg.dshUpdate && !cfg.pluginUpdate) {
    if (target === installed) {
      return {
        ran: true, action: 'detect-only', changed: false,
        reason: 'DSH at target; plugin-only updates off', detected: true, targetVersion: target,
      }
    }
    return executeLine(cfg.line, cfg, scanned)
  }

  // 2e) Both on (全选 / original strategy) -> DSH target differs OR plugins lag
  //     behind the target line's pins. Already at target is a silent no-op.
  //     On `full`, applyLine aligns plugins FIRST, then swaps DSH; on DSH-first
  //     lines it keeps DSH-first order. Both obey the line's strategy.
  const drift = await pluginDrift(scanned.lines?.[cfg.line]?.pins || {})
  if (target === installed && drift.length === 0) {
    return {
      ran: true, action: 'detect-only', changed: false,
      reason: 'already at target', targetVersion: target, detected: true,
    }
  }
  return executeLine(cfg.line, cfg, scanned)
}
