// Core engine — deliberately small.
//
// What this plugin really is: a "check for updates" for DSH + a thin version
// compatibility manager. DSH is a global npm package; to change its version we
// just `npm install -g @deepseek-ai/dsh@<v>` (what the old working script did).
// NO 1.4G copy, NO snapshots, NO symlink hot-swap, NO long-lived state machine.
//
// Split responsibilities (as specified):
//   1. The SCRIPT scans plugins + npm, decides compatibility, updates DSH and
//      plugins to a chosen version, and PRINTS/emits the compatibility result.
//   2. The SETTINGS PAGE reads that result and lets the user pick a line; it
//      only passes the choice as a parameter + triggers a restart.
//   3. The actual swap runs at boot, after the restart — never in the page.

import fsp from 'node:fs/promises'
import path from 'node:path'
import { run, readJson, writeJson, log, DRY, toolEnv, cmpVerDesc, satisfies } from './util.mjs'
import {
  DSH_PACKAGE, PNPM, DSH_PKG_JSON, PROFILE_PKG, PROFILE_DIR, PATCH_FILE, VM_HOME,
  PROFILE, isThirdPartyPlugin, LINES, T,
} from './config.mjs'
import {
  latestDshVersion, versionsOfDsh, latestPrerelease, pickCompatibleVersion,
} from './compat.mjs'
import {
  getConfig, getLine,
} from './config-state.mjs'
import {
  getBackup, previousVersion, recordCurrent, recordAfter, writeState,
} from './backup.mjs'
import { appendLog } from './logs.mjs'
import { appendHistory } from './history.mjs'
import { readIncompatible, markIncompatible } from './incompatible.mjs'

export async function currentVersion() {
  try { return JSON.parse(await fsp.readFile(DSH_PKG_JSON, 'utf8')).version || null }
  catch { return null }
}

async function readProfile() { return await readJson(PROFILE_PKG, {}) }

/** Exact version actually installed in the profile's node_modules. */
export async function installedPluginVersion(pkg) {
  try {
    const p = path.join(PROFILE_DIR, 'node_modules', ...pkg.split('/'), 'package.json')
    return JSON.parse(await fsp.readFile(p, 'utf8')).version || null
  } catch { return null }
}

function pinMatches(installed, pin) {
  if (!installed) return false
  if (pin === undefined || pin === null || pin === '') return true
  const s = String(pin)
  // Exact pins (what scan emits) compare by equality; ranges use semver.
  if (/^[\^~><=*x\s]/.test(s) || /\s|\|\|/.test(s)) return satisfies(installed, s)
  return installed === s
}

/**
 * Plugins whose installed version does not match the target line's pins.
 * Lets boot update plugins INDEPENDENTLY of DSH (even when DSH is already at
 * the target version, plugins still move to their compatible versions).
 */
export async function pluginDrift(pins) {
  const out = []
  for (const [pkg, pin] of Object.entries(pins || {})) {
    const installed = await installedPluginVersion(pkg)
    if (!pinMatches(installed, pin)) out.push({ pkg, installed, target: String(pin) })
  }
  return out
}

function managedPlugins(manifest) {
  const deps = manifest?.dependencies || {}
  // All profile dependencies are plugins except official @deepseek-ai/* bundles
  // and this manager itself. Derived from the profile so newly installed
  // plugins are picked up without touching code.
  return Object.keys(deps).filter(isThirdPartyPlugin)
}

/**
 * Decide, for a given DSH version, the newest compatible version of every
 * managed plugin. A plugin with NO compatible version is reported as one that
 * DSH itself will skip (we do not disable it again) — see the DSH preflight:
 * `row.disabled = true` for incompatible peers.
 */
async function compatibilityAt(dshVersion, plugins, incompatible = {}) {
  const pins = {}
  const noCompatible = []
  for (const pkg of plugins) {
    // Skip versions already tagged incompatible by a real load test.
    const v = await pickCompatibleVersion(pkg, dshVersion, 12, incompatible[pkg] || [])
    if (v) pins[pkg] = v
    else noCompatible.push(pkg)
  }
  return { pins, noCompatible }
}

/**
 * SCAN — the script's compatibility report. Produces the three recommendation
 * lines and hands them to the settings page (first half of the two-way param
 * passing). Read-only: only npm metadata queries.
 */
export async function scan() {
  const current = await currentVersion()
  const [alpha, allVersions, profile] = await Promise.all([
    latestPrerelease(), versionsOfDsh(), readProfile(),
  ])
  // Derive "latest" from the same full version list `full` walks, so the
  // DSH-first line can never lag below the full-featured line when npm's
  // `latest` dist-tag trails a newer rc published under `next`.
  const latest = await latestDshVersion(allVersions)
  if (!latest) throw new Error('取不到最新 DSH 版本（检查镜像/网络）')
  if (!current) throw new Error('读不到当前 DSH 版本')

  const plugins = managedPlugins(profile)
  const recent = [...new Set([latest, ...allVersions])].filter(Boolean).sort(cmpVerDesc)
  // Versions that failed a real load test are skipped everywhere.
  const incompatible = await readIncompatible()

  // Full-featured line: newest DSH where EVERY managed plugin has a compatible
  // version (so all plugins work). Walk newest -> oldest; still move forward.
  let fullV = null, fullCompat = null
  for (const v of recent.slice(0, 30)) {
    const c = await compatibilityAt(v, plugins, incompatible)
    if (c.noCompatible.length === 0) { fullV = v; fullCompat = c; break }
  }
  if (!fullV) { fullV = latest; fullCompat = await compatibilityAt(latest, plugins, incompatible) }

  // DSH-first line: newest stable, plugins updated to their compatible version;
  // plugins with no compatible version are skipped by DSH itself.
  const dshCompat = await compatibilityAt(latest, plugins, incompatible)

  // Alpha line.
  const alphaV = alpha && alpha !== latest ? alpha : null
  const alphaCompat = alphaV ? await compatibilityAt(alphaV, plugins, incompatible) : null

  // Plugin-only target: newest plugin versions compatible with the DSH version
  // that is INSTALLED right now. Used by the "plugin update" switch, which
  // never changes DSH. Not a selectable line — just a scan byproduct.
  const currentCompat = await compatibilityAt(current, plugins, incompatible)

  const lines = {
    'dsh-latest': { ...LINES['dsh-latest'], version: latest, pins: dshCompat.pins, disabled: dshCompat.noCompatible },
    full: { ...LINES.full, version: fullV, pins: fullCompat.pins, disabled: [] },
    alpha: alphaV
      ? { ...LINES.alpha, version: alphaV, pins: alphaCompat.pins, disabled: alphaCompat.noCompatible }
      : { ...LINES.alpha, version: null, pins: {}, disabled: [], note: '当前没有比稳定版更新的 alpha' },
  }

  const result = {
    ok: true,
    current, latest, alpha: alphaV,
    currentPins: currentCompat.pins,
    currentNoCompatible: currentCompat.noCompatible,
    plugins,
    lines,
    recent: recent.slice(0, 12),
    selected: await getLine(),
    at: new Date().toISOString(),
  }
  await writeJson(path.join(VM_HOME, 'scan.json'), result)
  return result
}

function printScan(r) {
  const L = []
  L.push('DSH 版本管理 — 更新检测报告')
  L.push('─'.repeat(50))
  L.push(`当前 DSH : ${r.current}`)
  L.push(`最新稳定 : ${r.latest}`)
  L.push(`最新预览 : ${r.alpha || '（无更新的 alpha）'}`)
  L.push(`三方插件 : ${r.plugins.join(', ') || '无'}`)
  L.push('')
  L.push('可选版本线（选一条作为默认，重启后生效）:')
  for (const [key, ln] of Object.entries(r.lines)) {
    if (!ln.version) continue
    L.push(`  [${key}] ${ln.label} → DSH ${ln.version || '-'}  (${ln.strategy})`)
    const pinEntries = Object.entries(ln.pins || {})
    if (pinEntries.length) L.push(`        插件: ${pinEntries.map(([p, v]) => `${p}@${v}`).join(', ')}`)
    if (ln.disabled?.length) L.push(`        DSH 将跳过（无兼容版）: ${ln.disabled.join(', ')}`)
  }
  process.stdout.write(L.join('\n') + '\n')
}

/** Read-only check: print the scan report. */
export async function check() {
  const r = await scan()
  printScan(r)
  return r
}

/** Install one DSH version with npm. The single primitive all swaps reduce to. */
async function installDsh(version) {
  log(`npm install -g ${DSH_PACKAGE}@${version}`)
  const r = await run('npm', [
    'install', '-g', `${DSH_PACKAGE}@${version}`, '--no-audit', '--no-fund',
  ], { timeout: T.npmInstall, env: toolEnv(), mutates: true })
  if (r.code !== 0) throw new Error(`npm 安装 dsh@${version} 失败: ${String(r.stderr).slice(-500)}`)
  if (!DRY) {
    const now = await currentVersion()
    if (now !== version) throw new Error(`安装后版本不符: 期望 ${version}, 实际 ${now}`)
  }
  log(`dsh 已切换到 ${version}`)
}

/**
 * Update third-party plugins to their pinned versions, INDEPENDENTLY of the
 * DSH install (this is the "separate the two updates" rule). Uses pnpm in the
 * profile dir, with `dsh plugin` semantics (peer resolution against the new DSH).
 */
async function applyPluginPins(pins) {
  const entries = Object.entries(pins || {})
  if (!entries.length) return { updated: [] }
  const drift = await pluginDrift(pins)
  if (!drift.length) {
    log('三方插件已是目标版本，跳过')
    return { updated: [] }
  }
  const specs = drift.map(d => `${d.pkg}@${d.target}`)
  log(`更新三方插件: ${specs.join(', ')}`)
  const r = await run('pnpm', ['add', '--save-exact', '--no-frozen-lockfile', ...specs], {
    cwd: PROFILE_DIR, timeout: T.npmInstall, env: toolEnv(), mutates: true,
  })
  if (r.code !== 0) throw new Error(`pnpm add 插件失败: ${String(r.stderr).slice(-400)}`)
  if (!DRY) {
    const left = await pluginDrift(pins)
    if (left.length) throw new Error(`插件更新后版本不符: ${left.map(d => `${d.pkg}@${d.target}(实际 ${d.installed || '缺失'})`).join(', ')}`)
  }
  return { updated: drift }
}

/**
 * Disable a plugin at the cordis level so it is NOT injected and cannot affect
 * the DSH process. This is the official, reversible `disabled: true` row patch
 * in cordis.patch.yml — NOT deleting the package. Used only for plugins that
 * pass the static peer check but still break at runtime on the DSH-first line.
 */
async function disablePlugin(pkg) {
  let text = ''
  try { text = await fsp.readFile(PATCH_FILE, 'utf8') } catch { text = '' }
  const marker = `dsh-auto-update:disabled:${pkg}`
  if (text.includes(marker)) return false
  const block = `\n# ${marker}\n- id: ${JSON.stringify(pkg)}\n  disabled: true\n`
  if (!DRY) await fsp.appendFile(PATCH_FILE, block)
  log(`已禁用插件注入: ${pkg}`)
  return true
}

/**
 * Decide which drifted plugins deserve an "incompatible" tag after a failed
 * load test. The test proves the COMBINATION broke DSH, not which plugin did
 * it. Tagging every changed plugin condemns innocent ones (one bad plugin out
 * of three -> all three blacklisted). Attribute only when unambiguous:
 *   - exactly one plugin changed -> that one is the culprit
 *   - several changed -> only those named in the load error text
 *   - none named -> [] (still rollback; we just retry instead of poisoning)
 * Pure function, exported so this safety rule can be tested in isolation.
 */
export function culpritsFromFailure(drift, detail = '') {
  if (!drift || drift.length === 0) return []
  if (drift.length === 1) return drift
  const text = String(detail || '')
  if (!text) return []
  return drift.filter(d => text.includes(d.pkg) || text.includes(d.pkg.split('/').pop()))
}

/** Verify the combination composes. Non-zero => something still broken. */
async function verify() {
  const r = await run('dsh', ['--profile', PROFILE, '--dump-config'], {
    timeout: 90000, env: toolEnv(),
  })
  return { ok: r.code === 0, detail: String(r.stderr).slice(-600) }
}

/**
 * APPLY — execute one recommendation line. Called ONLY at boot after restart.
 * Flow: snapshot current -> apply in the line's strategy order -> verify
 * (actual load test) -> on failure roll everything back -> record backup/log.
 *   `full` (插件优先): align plugins to the target pins FIRST, then swap DSH.
 *   `dsh-latest` / `alpha` (DSH 优先): swap DSH first, then plugins follow;
 *     plugin alignment never blocks the DSH move on those lines.
 * Any hard failure rolls back to the previous version.
 */
export async function applyLine(key, preScanned = null, opts = {}) {
  // `preScanned` lets the boot executor reuse the detection it already ran
  // unconditionally at startup, avoiding a second round of npm queries.
  // `opts.onlyPlugins` = plugin-update mode: keep the installed DSH, refresh
  //   plugins to `opts.pins` (versions compatible with the current DSH).
  const r = preScanned || await scan()
  const ln = r.lines[key]
  if (!ln || !ln.version) throw new Error(`版本线 ${key} 不可用（没有可选版本）`)
  const before = r.current
  const onlyPlugins = !!opts.onlyPlugins
  // `full` is 插件优先: plugins must be aligned before DSH moves. DSH-first
  // lines keep the original DSH-then-plugins order and never wait for plugins.
  const pluginsFirst = key === 'full' && !onlyPlugins
  const target = onlyPlugins ? before : ln.version
  const pins = onlyPlugins
    ? (opts.pins || r.currentPins || {})
    : (ln.pins || {})
  const dshChanged = target !== before
  const drift = await pluginDrift(pins)
  const pluginChanges = drift.map(d => `${d.pkg} ${d.installed || '缺失'} → ${d.target}`)

  // Exact installed versions before the change, for plugin rollback.
  const oldExact = {}
  for (const p of r.plugins || []) {
    const v = await installedPluginVersion(p)
    if (v) oldExact[p] = v
  }

  const notes = []
  const opLabel = onlyPlugins ? '仅插件更新' : ln.label
  const opLine = onlyPlugins ? 'plugin-update' : key
  notes.push(onlyPlugins
    ? `模式: 仅插件更新（DSH 保持 ${before}，插件按当前版本兼容线更新）`
    : `目标版本线: ${key} (${ln.label} / ${ln.strategy})`)
  if (pluginsFirst) notes.push('执行顺序: 插件优先（先对齐插件，再换 DSH）')
  else if (!onlyPlugins) notes.push('执行顺序: DSH 优先（先换 DSH，再更新插件）')
  notes.push(`DSH: ${before} -> ${target}`)
  if (Object.keys(pins).length) notes.push(`插件版本: ${Object.entries(pins).map(([p, v]) => `${p}@${v}`).join(', ')}`)
  if (drift.length) notes.push(`待更新插件: ${pluginChanges.join(', ')}`)

  // Up to date means BOTH DSH and plugins are already at the target.
  if (!dshChanged && drift.length === 0) {
    notes.push('DSH 与插件均已是目标版本，无需更换')
    log(`已是目标版本 ${target} 且插件一致，无需更新`)
    await appendLog(target, notes.join('\n') + '\n结果: 无需更新')
    await appendHistory({ from: before, to: target, line: opLine, label: opLabel, result: 'up-to-date' })
    await writeState({ status: 'up-to-date', version: target, line: opLine })
    return { changed: false, dshChanged: false, pluginsChanged: false, version: target }
  }
  if (!dshChanged) notes.push('DSH 已是目标版本，仅更新三方插件')

  // Snapshot BEFORE changing anything (current becomes the next backup).
  await recordCurrent(before)
  await writeState({ status: dshChanged ? 'updating' : 'updating-plugins', line: opLine, from: before, to: target, plugins: drift.map(d => d.pkg) })

  try {
    let applied = { updated: [] }
    if (pluginsFirst) {
      // 插件优先: never boot a newer DSH against stale plugins.
      if (drift.length) {
        applied = await applyPluginPins(pins)
        notes.push('插件优先: 已先把三方插件对齐到目标版本')
      }
    }
    if (dshChanged) await installDsh(target)
    if (!pluginsFirst) {
      applied = await applyPluginPins(pins)
    }
    const pluginsChanged = DRY ? drift.length > 0 : applied.updated.length > 0

    // ACTUAL compatibility test — version/peer declarations are only a static
    // pre-filter. We really load the new combination; if it fails, throw and
    // let the existing catch restore DSH + plugins to the pre-update state.
    // This is the ONLY compatibility judgement, and it applies to all lines
    // and plugin-only mode alike.
    const v = await verify()
    if (!v.ok) {
      const culprits = culpritsFromFailure(drift, v.detail)
      if (!culprits.length && drift.length > 1) {
        log('加载测试失败但无法定位具体插件，本次不打不兼容标签（仍会回退）')
      }
      for (const d of culprits) await markIncompatible(d.pkg, d.target)
      throw new Error(`实际加载测试失败（插件与 DSH 不兼容）: ${v.detail}`)
    }

    await recordAfter(target)
    await writeState({ status: 'ok', line: opLine, from: before, to: target, dshChanged, pluginsChanged })
    notes.push(`结果: 成功${dshChanged ? '' : '（仅插件更新）'}${ln.disabled?.length ? `；DSH 自带跳过: ${ln.disabled.join(', ')}` : ''}`)
    await appendLog(target, notes.join('\n'))
    await appendHistory({
      from: before, to: target, line: opLine, label: opLabel, result: 'ok',
      type: dshChanged ? 'dsh' : 'plugins', dshChanged, pluginsChanged,
      pluginChanges, plugins: pins,
    })
    log(dshChanged
      ? `更新完成: dsh ${target} (${opLabel})`
      : `插件更新完成: dsh 维持 ${target} (${opLabel})`)
    return { changed: dshChanged, dshChanged, pluginsChanged, version: target, from: before, line: opLine }
  } catch (e) {
    const err = String(e?.message || e)
    notes.push(`结果: 失败 - ${err}；回退到 ${before}`)
    log(`更新失败: ${err}；回退到 ${before}`)
    let result = 'failed'
    try {
      if (dshChanged) await installDsh(before)
      if (Object.keys(oldExact).length) await applyPluginPins(oldExact)
      result = 'rolled-back'
      await writeState({ status: 'rolled-back', line: opLine, from: target, to: before, error: err })
      log(`已回退到 dsh ${before} 及原插件版本`)
    } catch (rb) {
      result = 'rollback-failed'
      await writeState({ status: 'rollback-failed', line: opLine, error: String(rb?.message || rb) })
      log(`回退也失败: ${rb?.message || rb}`)
    }
    await appendHistory({
      from: before, to: target, line: opLine, label: opLabel, result,
      type: dshChanged ? 'dsh' : 'plugins', dshChanged, pluginsChanged: drift.length > 0,
      pluginChanges, error: err,
    })
    await appendLog(target, notes.join('\n'))
    throw e
  }
}

export async function status() {
  const [r, cfg, bk] = await Promise.all([scan().catch(() => null), getConfig(), getBackup()])
  const cur = await currentVersion()
  const L = []
  L.push('DSH 版本管理状态')
  L.push('─'.repeat(46))
  L.push(`当前 DSH   : ${cur || '未知'}`)
  L.push(`默认版本线 : ${cfg.line} (${LINES[cfg.line]?.label || cfg.line})`)
  L.push(`自动更新   : ${cfg.autoUpdate ? '全选（DSH+插件）' : '未全选'}`)
  L.push(`  DSH 更新   : ${cfg.dshUpdate ? '开' : '关'}（目标版本变化时更新，连带插件；full 线需插件先对齐）`)
  L.push(`  插件更新   : ${cfg.pluginUpdate ? '开' : '关'}（DSH 不动，只更新兼容插件）`)
  L.push(`日志保留   : ${cfg.logKeep} 个版本`)
  if (bk?.current) L.push(`当前备份   : ${bk.current.version}`)
  if (bk?.previous) L.push(`上一版本   : ${bk.previous.version}`)
  process.stdout.write(L.join('\n') + '\n')
  return { current: cur, config: cfg, backup: bk, scan: r }
}

export async function versions() {
  const vs = (await versionsOfDsh()).slice(0, 12)
  const cur = await currentVersion()
  process.stdout.write(`npm 上的 DSH 版本（可切换任意版本）:\n` +
    vs.map(v => `  ${v === cur ? '→' : ' '} ${v}`).join('\n') + '\n')
  return vs
}

export async function switchVersion(version) {
  if (!version) throw new Error('switch 需要版本号')
  const before = await currentVersion()
  await recordCurrent(before)
  try {
    await installDsh(version)
    await recordAfter(version)
    await writeState({ status: 'switched', to: version, from: before })
    await appendLog(version, `切换: ${before} -> ${version}\n结果: 成功`)
    await appendHistory({ from: before, to: version, line: 'custom', label: '指定版本', result: 'switched', type: 'dsh', dshChanged: before !== version, pluginsChanged: false })
    process.stdout.write(`已切换到 dsh ${version}\n`)
    return { version, changed: before !== version, from: before }
  } catch (e) {
    await appendHistory({ from: before, to: version, line: 'custom', label: '指定版本', result: 'failed', error: String(e?.message || e) })
    throw e
  }
}

export async function rollback(version) {
  const target = version || await previousVersion()
  if (!target) throw new Error('没有可回退的版本，请指定版本号')
  return await switchVersion(target)
}
