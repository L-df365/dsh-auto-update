// Lightweight backup / rollback.
//
// There is NO copying of the 1.4G npm package and NO snapshots. A "version" is
// just (a) the global @deepseek-ai/dsh version and (b) the profile's plugin
// manifest. Both are a few KB of JSON. Swapping versions is `npm install -g`
// (core.mjs) + restoring the manifest + a restart. npm's cache already holds
// the tarballs, so going back is fast and offline-friendly.

import path from 'node:path'
import { readJson, writeJson } from './util.mjs'
import {
  BACKUP_FILE, STATE_FILE, PROFILE_PKG, PROFILE_DIR,
  isThirdPartyPlugin,
} from './config.mjs'

function pluginVersions(manifest) {
  const deps = manifest?.dependencies || {}
  const out = {}
  for (const p of Object.keys(deps)) if (isThirdPartyPlugin(p)) out[p] = deps[p]
  return out
}

async function readProfile() {
  return await readJson(PROFILE_PKG, {})
}

/** Snapshot = current version + plugin versions + enabled bundle list. Tiny. */
export async function snapshot(version) {
  const m = await readProfile()
  return {
    version,
    plugins: pluginVersions(m),
    bundles: m?.dsh?.profile?.bundles || [],
    at: new Date().toISOString(),
  }
}

/**
 * Record state BEFORE an update: current becomes backup, new becomes current.
 * backup.json = { current: <snap>, previous: <snap> }.
 */
export async function recordCurrent(version) {
  const bk = await readJson(BACKUP_FILE, { current: null, previous: null })
  const snap = await snapshot(version)
  // Only shift current->previous if current is different (avoid clobbering the
  // real previous version with a no-op re-seed).
  if (!bk.current || bk.current.version !== snap.version) {
    bk.previous = bk.current
  }
  bk.current = snap
  await writeJson(BACKUP_FILE, bk)
  return bk
}

/** Point current at a new version AFTER a successful swap (keep previous). */
export async function recordAfter(version) {
  const bk = await readJson(BACKUP_FILE, { current: null, previous: null })
  bk.current = await snapshot(version)
  await writeJson(BACKUP_FILE, bk)
  return bk
}

export async function getBackup() {
  return await readJson(BACKUP_FILE, { current: null, previous: null })
}

/** The "上一版本" line: the version before the last successful change. */
export async function previousVersion() {
  const bk = await getBackup()
  return bk?.previous?.version || null
}

/**
 * Restore a snapshot's plugin manifest. Rewrites only third-party dependency
 * versions and the bundle enable/disable list; official bundles are preserved.
 */
export async function restoreManifest(snap) {
  if (!snap) return
  const m = await readProfile()
  m.dependencies = m.dependencies || {}
  for (const [p, v] of Object.entries(snap.plugins || {})) m.dependencies[p] = v
  if (Array.isArray(snap.bundles)) {
    m.dsh = m.dsh || {}
    m.dsh.profile = m.dsh.profile || {}
    m.dsh.profile.bundles = snap.bundles
  }
  await writeJson(PROFILE_PKG, m)
}

export async function lastState() {
  return await readJson(STATE_FILE, null)
}

export async function writeState(obj) {
  await writeJson(STATE_FILE, { ...obj, at: new Date().toISOString() })
}

export { path }
