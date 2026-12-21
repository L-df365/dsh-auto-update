// Plugin-version "incompatible" tags.
//
// A version/peer declaration is only a static pre-filter. The real judgement
// is an actual load test (verify) AFTER the swap. If a plugin version breaks
// DSH in that test, we tag exactly that version here. Future scans skip it
// when picking a compatible version, so the same bad version is never tested
// twice (no update -> crash -> rollback -> re-update loop). Tags are per
// plugin+version, not tied to a DSH version — the simplest possible memory.

import { INCOMPATIBLE_FILE } from './config.mjs'
import { readJson, writeJson, log, DRY } from './util.mjs'

/** Read the tag map: { "<plugin-name>": ["<version>", ...], ... }. */
export async function readIncompatible() {
  const m = await readJson(INCOMPATIBLE_FILE, {})
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {}
}

/** Is a specific plugin version tagged incompatible? */
export async function isIncompatible(pkg, version) {
  if (!pkg || !version) return false
  const m = await readIncompatible()
  return Array.isArray(m[pkg]) && m[pkg].includes(String(version))
}

/** Tag one plugin version as incompatible. Idempotent. */
export async function markIncompatible(pkg, version) {
  if (!pkg || !version) return false
  const m = await readIncompatible()
  const list = Array.isArray(m[pkg]) ? m[pkg] : []
  const v = String(version)
  if (list.includes(v)) return false
  list.push(v)
  m[pkg] = list
  if (!DRY) await writeJson(INCOMPATIBLE_FILE, m)
  log(`已标记插件版本不兼容: ${pkg}@${v}（下次选版本时跳过）`)
  return true
}
