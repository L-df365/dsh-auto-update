// Paths and constants — inferred from the running process, never hardcoded to
// one machine. The plugin must work the same on nvm / system Node / Homebrew /
// Windows / a portable install; only the *behaviour* (npm install -g etc.) is
// shared. Anything a user needs to override can be set via environment vars.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const HOME = process.env.HOME || os.homedir()
export const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')
export const PROFILE = process.env.DSH_PROFILE || 'web'
export const PROFILE_DIR = path.join(DSH_HOME, 'profiles', PROFILE)

const IS_WIN = process.platform === 'win32'
const exeDir = path.dirname(process.execPath)
const ext = (name) => (IS_WIN ? `${name}.cmd` : name)

/**
 * Find the Node prefix that actually owns the installed DSH package.
 * Priority: explicit override -> the prefix of the current executable ->
 * newest nvm installation that contains DSH -> best-effort parent of execPath.
 * This keeps `npm install -g` targeting the same package DSH runs from, even
 * when the controlling shell uses a different Node version.
 */
function inferNodeRoot() {
  if (process.env.DSH_VM_NODE_ROOT) return process.env.DSH_VM_NODE_ROOT

  const hasDsh = (root) => fs.existsSync(
    path.join(root, 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
  )
  for (const candidate of [path.resolve(exeDir, '..'), exeDir]) {
    if (hasDsh(candidate)) return candidate
  }

  const nvmDir = process.env.NVM_DIR || path.join(HOME, '.nvm')
  const versionsRoot = fs.existsSync(path.join(nvmDir, 'versions', 'node'))
    ? path.join(nvmDir, 'versions', 'node')
    : path.join(nvmDir, 'versions', 'node')
  try {
    const dirs = fs.readdirSync(versionsRoot)
      .filter(d => /^v?\d/.test(d))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const d of dirs) {
      const root = path.join(versionsRoot, d)
      if (hasDsh(root)) return root
    }
  } catch {}

  return path.resolve(exeDir, '..')
}

export const NODE_ROOT = inferNodeRoot()
export const NODE = process.execPath

/** Locate a global CLI (npm/pnpm/dsh) across nvm, homebrew and Windows layouts. */
function toolPath(name) {
  const candidates = [
    path.join(NODE_ROOT, 'bin', ext(name)),
    path.join(NODE_ROOT, ext(name)),
    path.join(exeDir, ext(name)),
    path.join(NODE_ROOT, 'Scripts', ext(name)),
  ]
  return candidates.find(p => fs.existsSync(p)) || candidates[0]
}

export const NPM = toolPath('npm')
export const PNPM = toolPath('pnpm')
export const DSH_BIN = toolPath('dsh')

/** The package.json of the *running* DSH install (global npm root). */
function globalPkgJson(pkg) {
  const candidates = [
    path.join(NODE_ROOT, 'lib', 'node_modules', pkg, 'package.json'),
    path.join(NODE_ROOT, 'node_modules', pkg, 'package.json'),
  ]
  return candidates.find(p => fs.existsSync(p)) || candidates[0]
}
export const DSH_PKG_JSON = globalPkgJson('@deepseek-ai/dsh')

// All plugin-owned state lives in one small directory. No version store, no
// snapshots: the big npm package is never copied. We keep only version numbers
// and tiny JSON manifests, and use npm/pnpm to move between versions.
// One-time migration: earlier builds used ~/.dsh/version-manager. Rename it
// to the new home so config/history/incompatible tags survive the rename.
// Only migrates when the new dir is absent — never overwrites newer state.
const LEGACY_VM_HOME = path.join(DSH_HOME, 'version-manager')
export const VM_HOME = path.join(DSH_HOME, 'auto-update')
try {
  if (VM_HOME !== LEGACY_VM_HOME && !fs.existsSync(VM_HOME) && fs.existsSync(LEGACY_VM_HOME)) {
    fs.renameSync(LEGACY_VM_HOME, VM_HOME)
  }
} catch {}
export const STATE_FILE = path.join(VM_HOME, 'state.json')          // last operation result
export const BACKUP_FILE = path.join(VM_HOME, 'backup.json')        // current + previous version+manifest
export const CONFIG_FILE = path.join(VM_HOME, 'config.json')        // selected line / autoUpdate / logKeep
export const PENDING_FILE = path.join(VM_HOME, 'pending.json')      // control: settings only writes intent
export const LOG_DIR = path.join(VM_HOME, 'update-logs')            // per-version update logs (grown by boot)
export const HISTORY_FILE = path.join(VM_HOME, 'history.jsonl')     // append-only upgrade history (grown by script)
export const HISTORY_KEEP = 50                                       // max history entries to retain
export const MANAGER_LOG = path.join(VM_HOME, 'auto-update.log')    // plugin's own thin trace
export const INCOMPATIBLE_FILE = path.join(VM_HOME, 'incompatible.json') // plugin versions that failed the real load test
export const LOCK_FILE = path.join(VM_HOME, 'boot.lock')           // only one boot executor at a time
export const LOCK_TTL = 20 * 60 * 1000                             // stale lock after 20 min
export const PATCH_FILE = path.join(PROFILE_DIR, 'cordis.patch.yml') // where we disable a broken plugin
export const PROFILE_PKG = path.join(PROFILE_DIR, 'package.json')

export const DSH_PACKAGE = '@deepseek-ai/dsh'

// Which profile dependencies are third-party plugins we manage. Derived from
// the profile itself, NOT a hardcoded list — users install new plugins after
// this manager, so the set must grow automatically. Everything in the profile
// dependencies is a plugin except official @deepseek-ai/* bundles and this
// manager itself (a local file: link that must never be version-managed).
export function isThirdPartyPlugin(pkg) {
  if (!pkg) return false
  // Our own package (npm scoped name and legacy unscoped name) is never a
  // managed third-party plugin, wherever it is installed from.
  if (pkg === '@l-df365/dsh-auto-update' || pkg === 'dsh-auto-update') return false
  // Official DSH bundles are not third-party plugins either.
  if (pkg.startsWith('@deepseek-ai/')) return false
  return true
}

// The three recommendation "lines". Strategy is bound to a line: choosing a
// strategy simply changes which version is selected — strategy becomes the
// line's description, not a separate dropdown.
//
// `current` and `backup` were removed as selectable lines: "keep current" is
// simply autoUpdate off (the current version is always shown at the top), and
// "previous version" duplicates the one-click restore in upgrade history.
// The internal backup.json/rollback machinery is still used for failure
// rollback and history restore — it is no longer offered as a strategy line.
export const LINES = {
  'dsh-latest': { label: '最新 DSH',   strategy: 'DSH 优先',              desc: '直接升级到最新 DSH；不要求插件先对齐，插件跟不上或跑不起来就关掉它，保证 DSH 活着' },
  'full':       { label: '功能最全',   strategy: '插件优先',              desc: '先把三方插件对齐到兼容版本，再升级到所有插件都有兼容版本的最新 DSH，功能最全' },
  alpha:        { label: '最新预览',   strategy: '预览版',                desc: '直接升级到最新 alpha 预览版；不要求插件先对齐（不一定稳定）' },
}
export const DEFAULT_LINE = 'full'
export const DEFAULT_LOG_KEEP = 5
// Detection (scan) is unconditional on every boot — it is the script's first
// job, not an option. What to APPLY is controlled by two independent switches,
// but the SELECTED LINE'S STRATEGY always wins over the switches:
//   dshUpdate    — when DSH has a newer target, swap DSH and (as part of that
//                  swap) bring plugins to the new version's compatible pins.
//                  Plugin-only drift does NOT trigger an update.
//   pluginUpdate — never change DSH; refresh plugins to versions compatible
//                  with the CURRENTLY installed DSH.
// Exception (full / 插件优先): the line requires plugins to be aligned to its
// pins BEFORE DSH moves. Even with pluginUpdate off, a dshUpdate-triggered swap
// aligns plugins first — the original strategy outranks the switch. On the
// DSH-first lines (dsh-latest / alpha), dshUpdate-only ignores plugin
// alignment and swaps DSH directly.
// `autoUpdate` is the UI "select all": true iff both are on. Legacy config.json
// may still carry `autoCheck`/`autoUpdate`; see config-state.mjs for migration.
export const DEFAULT_AUTOUPDATE = true
export const DEFAULT_DSH_UPDATE = true
export const DEFAULT_PLUGIN_UPDATE = true

// Hints only — the supervisor layer discovers the real unit/port by evidence
// and lets the user override them in restart.json. No restart command is
// derived from these values directly.
export const WEB_UNIT = process.env.DSH_WEB_UNIT || 'dsh-web.service'
export const WEB_PORT = Number(process.env.DSH_WEB_PORT || process.env.DSH_PORT || 3080)
export const API_PREFIX = '/api/dsh-auto-update'

export const T = {
  npmQuery: 45000,
  npmInstall: 900000,
  healthWait: 60,
  healthTick: 2,
  restartDelay: 3,
}
