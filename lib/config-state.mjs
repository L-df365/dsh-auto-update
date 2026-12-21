// Small user config: default version line, the two auto-update switches, and
// log retention.
//
// "Strategy" is no longer a separate dropdown: it is bound to the chosen line
// (see LINES in config.mjs). Choosing a line sets the strategy implicitly.
//
// Detection is NOT configurable: `scan()` runs on every boot unconditionally
// (probe installed version -> latest -> target, then compare). What to APPLY is
// controlled by two independent switches:
//   dshUpdate    — DSH target differs -> swap DSH, and as part of that swap
//                  bring plugins to the new version's compatible pins.
//   pluginUpdate — keep the installed DSH, refresh plugins to versions
//                  compatible with that current version.
// `autoUpdate` is the settings-page "select all" checkbox: it is true only
// when BOTH switches are on, and toggling it sets both.

import {
  CONFIG_FILE, DEFAULT_LINE, DEFAULT_AUTOUPDATE,
  DEFAULT_DSH_UPDATE, DEFAULT_PLUGIN_UPDATE, DEFAULT_LOG_KEEP, LINES,
} from './config.mjs'
import { readJson, writeJson, log, DRY } from './util.mjs'

// Resolve the two switches from a raw config object, honouring legacy fields.
function resolveUpdates(c) {
  const hasDsh = typeof c.dshUpdate === 'boolean'
  const hasPlugin = typeof c.pluginUpdate === 'boolean'
  if (hasDsh || hasPlugin) {
    // A config written by this version (or a partial patch): a missing side
    // falls back to the default, not to the value of the other switch.
    return {
      dshUpdate: hasDsh ? c.dshUpdate : DEFAULT_DSH_UPDATE,
      pluginUpdate: hasPlugin ? c.pluginUpdate : DEFAULT_PLUGIN_UPDATE,
    }
  }
  // Legacy: `autoCheck` (oldest) or `autoUpdate` (single switch) -> both.
  const legacy = typeof c.autoUpdate === 'boolean'
    ? c.autoUpdate
    : (typeof c.autoCheck === 'boolean' ? c.autoCheck : DEFAULT_AUTOUPDATE)
  return { dshUpdate: legacy, pluginUpdate: legacy }
}

export async function getConfig() {
  const c = await readJson(CONFIG_FILE, {})
  // Retired lines: `current` and `backup` are no longer selectable. An old
  // config pinned to `current` meant "hold the installed version", so migrate
  // it to both switches off instead of silently switching the user to full.
  const legacyCurrent = c.line === 'current'
  const line = c.line && LINES[c.line] ? c.line : DEFAULT_LINE
  const updates = legacyCurrent
    ? { dshUpdate: false, pluginUpdate: false }
    : resolveUpdates(c)
  const result = {
    line,
    dshUpdate: updates.dshUpdate,
    pluginUpdate: updates.pluginUpdate,
    autoUpdate: updates.dshUpdate && updates.pluginUpdate, // select-all state
    logKeep: Number.isFinite(c.logKeep) ? c.logKeep : DEFAULT_LOG_KEEP,
  }
  // Migrate the file the first time we see an old shape (legacy field name, a
  // retired line, or the split switches not yet present).
  const needsWrite = c.autoCheck !== undefined
    || legacyCurrent
    || typeof c.dshUpdate !== 'boolean'
    || typeof c.pluginUpdate !== 'boolean'
  if (!DRY && needsWrite) {
    await writeJson(CONFIG_FILE, {
      ...c,
      line,
      dshUpdate: result.dshUpdate,
      pluginUpdate: result.pluginUpdate,
      autoUpdate: result.autoUpdate,
    })
  }
  return result
}

export async function getLine() { return (await getConfig()).line }

export async function setLine(line) {
  if (!LINES[line]) throw new Error(`未知版本线: ${line}`)
  const c = await getConfig()
  c.line = line
  if (!DRY) await writeJson(CONFIG_FILE, c)
  log(`默认版本线设为 ${line} (${LINES[line].strategy})`)
  return c
}

/** Set one or both switches. `autoUpdate` (select-all) sets both together. */
export async function setUpdates(patch = {}) {
  const c = await getConfig()
  if (typeof patch.autoUpdate === 'boolean') {
    c.dshUpdate = patch.autoUpdate
    c.pluginUpdate = patch.autoUpdate
  }
  if (typeof patch.dshUpdate === 'boolean') c.dshUpdate = patch.dshUpdate
  if (typeof patch.pluginUpdate === 'boolean') c.pluginUpdate = patch.pluginUpdate
  c.autoUpdate = c.dshUpdate && c.pluginUpdate
  if (!DRY) await writeJson(CONFIG_FILE, c)
  log(`更新开关: dshUpdate=${c.dshUpdate} pluginUpdate=${c.pluginUpdate} (全选=${c.autoUpdate})`)
  return getConfig()
}

// Backwards-compatible aliases for older callers / scripts.
export async function setAutoUpdate(enabled) { return setUpdates({ autoUpdate: !!enabled }) }
export const setAutoCheck = setAutoUpdate
export async function setDshUpdate(enabled) { return setUpdates({ dshUpdate: !!enabled }) }
export async function setPluginUpdate(enabled) { return setUpdates({ pluginUpdate: !!enabled }) }

export async function setLogKeep(keep) {
  const n = Math.trunc(Number(keep))
  if (!Number.isFinite(n) || n < 1 || n > 20) throw new Error('日志保留版本数须在 1-20')
  const c = await getConfig()
  c.logKeep = n
  if (!DRY) await writeJson(CONFIG_FILE, c)
  return c
}

export async function setConfig(patch = {}) {
  if (patch.line !== undefined) {
    if (!LINES[patch.line]) throw new Error(`未知版本线: ${patch.line}`)
    await setLine(patch.line)
  }
  if (patch.autoUpdate !== undefined || patch.dshUpdate !== undefined
    || patch.pluginUpdate !== undefined || patch.autoCheck !== undefined) {
    await setUpdates(patch)
  }
  // Legacy field name from older settings pages.
  if (patch.logKeep !== undefined) await setLogKeep(patch.logKeep)
  return getConfig()
}
