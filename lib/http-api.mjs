// Same-origin JSON API consumed by the settings page (client.js).
//
// Two-way parameter passing:
//   script -> page: GET /status returns the scan report (3 lines + plugin
//                   compatibility) produced by the CLI/boot script.
//   page  -> script: POST /select writes the chosen line into pending.json and
//                   triggers a restart; the swap runs at boot, never here.
// Slow npm work is never done inline; the settings page stays instant.

import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { VM_HOME, API_PREFIX, PENDING_FILE, LINES } from './config.mjs'
import { readJson, writeJson, log } from './util.mjs'
import { currentVersion } from './core.mjs'
import { getConfig, setConfig } from './config-state.mjs'
import { getBackup, lastState } from './backup.mjs'
import { listLogs, readLog, pruneLogs, getLogKeep } from './logs.mjs'
import { listHistory } from './history.mjs'
import { probeRestart, scheduleRestart } from './restart.mjs'

const TASK_FILE = path.join(VM_HOME, 'task.json')
const SCAN_FILE = path.join(VM_HOME, 'scan.json')
const CLI = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'bin', 'dsh-version-manager.mjs')
const NODE_BIN = process.execPath

function json(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw) return {}
  try { return JSON.parse(raw) } catch { return {} }
}

async function setTask(obj) { await writeJson(TASK_FILE, { ...obj, at: new Date().toISOString() }) }

/**
 * Older plugin-only history entries have no pluginChanges field. Recover the
 * exact changed plugins from the matching per-version log section so the UI
 * never has to show the whole pin list as if everything changed.
 */
async function pluginChangesFromLog(version, at) {
  if (!version || !at) return []
  const text = await readLog(version)
  if (!text) return []
  const blocks = text.split(/^=====\s*/m).slice(1).map((b) => {
    const nl = b.indexOf('\n')
    const stamp = b.slice(0, nl < 0 ? undefined : nl).replace(/\s*=====\s*$/, '').trim()
    return { stamp, body: nl < 0 ? '' : b.slice(nl + 1) }
  }).filter(b => b.stamp)
  const target = Date.parse(at)
  const block = blocks
    .map(b => ({ ...b, delta: Math.abs(Date.parse(b.stamp) - target) }))
    .filter(b => Number.isFinite(b.delta) && b.delta <= 10000)
    .sort((a, b) => a.delta - b.delta)[0]
  if (!block) return []
  const m = block.body.match(/待更新插件:\s*([^\n]+)/)
  if (!m) return []
  return m[1].split(',').map(s => s.trim()).filter(Boolean)
}

async function enrichedHistory(entries) {
  return Promise.all((entries || []).map(async (e) => {
    const pluginOnly = e?.type === 'plugins'
      || (e?.from && e?.from === e?.to && /^(ok|rolled-back|rollback-failed)$/.test(e?.result || ''))
    if (!pluginOnly || (Array.isArray(e.pluginChanges) && e.pluginChanges.length)) return e
    const changes = await pluginChangesFromLog(e.to, e.at)
    return changes.length ? { ...e, pluginChanges: changes } : e
  }))
}

/**
 * Read-only scan in background, tracked in task.json so the settings page can
 * show progress (refresh button). Never mutates DSH or plugins.
 */
async function startCheck() {
  try {
    await setTask({ status: 'running', action: 'check', log: ['检测中…'], startedAt: new Date().toISOString() })
    const child = spawn(NODE_BIN, [CLI, 'check'], {
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env },
    })
    const out = []
    const keep = (d) => { for (const l of String(d).split('\n')) if (l.trim()) out.push(l); if (out.length > 40) out.splice(0, out.length - 40) }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', async (e) => {
      log(`check launch failed: ${e}`)
      await setTask({ status: 'failed', action: 'check', log: out, error: String(e) })
    })
    child.on('close', async (code) => {
      if (code === 0) {
        log('settings page check finished')
        await setTask({ status: 'done', action: 'check', log: out, finishedAt: new Date().toISOString() })
      } else {
        log(`settings page check failed (code=${code})`)
        await setTask({ status: 'failed', action: 'check', log: out, error: out.slice(-10).join('\n') || `exit ${code}` })
      }
    })
    return true
  } catch (e) { log(`launch failed: ${e}`); return false }
}

/** Page -> script: choose a line, persist it, write intent, trigger restart. */
async function selectLine(line, version) {
  if (!line) return { ok: false, error: '缺少 line' }

  // Pure restart: no version intent written; boot still does its normal
  // auto-update decision (detect, then apply the default line if enabled).
  if (line === 'restart') {
    await setTask({ status: 'restart-pending', action: 'restart', line, log: [] })
    log('settings page requested restart (no line change)')
    const launchInfo = await scheduleRestart(1500)
    return { ok: true, status: 'restarting', line, launchMode: launchInfo?.mode }
  }

  // A concrete version (from the search box or "restore from history") is NOT
  // a line: never persist it as the default strategy. It is a one-off switch.
  // (`current`/`backup` lines were retired — keeping current = autoUpdate off,
  // and previous version is restored by concrete version via upgrade history.)
  const isVersion = /^\d/.test(line) || (!!version && /^\d/.test(version))
  const isTransient = isVersion
  if (!isTransient && !LINES[line]) return { ok: false, error: `未知版本线: ${line}` }
  const cfg = isTransient ? await getConfig() : await setConfig({ line })

  const intent = {
    line: isVersion ? (version || line) : line,
    requestedLine: line,
    version: version || null,
    requestedAt: new Date().toISOString(),
  }
  await writeJson(PENDING_FILE, intent)
  await setTask({ status: 'restart-pending', action: 'select', line, log: [] })
  log(`settings page selected line=${line}${version ? ` version=${version}` : ''} (transient=${isTransient}); triggering restart`)
  const launchInfo = await scheduleRestart(1500)
  return { ok: true, status: 'restarting', line, config: cfg, pending: intent, launchMode: launchInfo?.mode }
}

export function makeApiHandler() {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      let sub = url.pathname.startsWith(API_PREFIX)
        ? url.pathname.slice(API_PREFIX.length) : url.pathname
      sub = sub.replace(/^\/+|\/+$/g, '')
      const method = (req.method || 'GET').toUpperCase()

      // GET /status — script's compatibility report + everything the page needs.
      if (method === 'GET' && (sub === '' || sub === 'status')) {
        const [scan, cfg, active, state, bk, t, pending, restart, logs, historyRaw] = await Promise.all([
          readJson(SCAN_FILE, null), getConfig(), currentVersion(), lastState(),
          getBackup(), readJson(TASK_FILE, { status: 'idle' }),
          readJson(PENDING_FILE, null), probeRestart(), listLogs(), listHistory(),
        ])
        return json(res, 200, {
          ok: true,
          lines: LINES,
          scan,
          config: cfg,
          currentVersion: active,
          lastOperation: state,
          backup: bk,
          task: t,
          pending: pending?.line ? pending : null,
          restart,
          logs,
          history: await enrichedHistory(historyRaw),
          logKeep: await getLogKeep(),
        })
      }

      // GET /lines — refresh the report (runs the read-only scan in background).
      if (method === 'GET' && sub === 'lines') {
        const started = await startCheck()
        return json(res, 200, { ok: true, started })
      }

      // POST /select — { line, version? }: persist choice + restart.
      if (method === 'POST' && sub === 'select') {
        const body = await readBody(req)
        const r = await selectLine(body.line, body.version)
        return json(res, r.ok ? 200 : 400, r)
      }

      // POST /config — { line?, autoUpdate?, dshUpdate?, pluginUpdate?, logKeep? }
      // autoUpdate = select-all (sets both); individual switches are independent.
      // autoCheck accepted as legacy alias for autoUpdate.
      if (method === 'POST' && sub === 'config') {
        const cfg = await setConfig(await readBody(req))
        return json(res, 200, { ok: true, config: cfg })
      }

      // GET /logs and GET /logs/:version — read update logs (failure hints).
      if (method === 'GET' && sub === 'logs') {
        return json(res, 200, { ok: true, logs: await listLogs() })
      }
      if (method === 'GET' && sub.startsWith('logs/')) {
        const version = decodeURIComponent(sub.slice(5))
        return json(res, 200, { ok: true, version, text: await readLog(version) })
      }

      // POST /logs/prune — plugin deletes logs older than the newest N versions.
      if (method === 'POST' && sub === 'logs/prune') {
        const deleted = await pruneLogs()
        return json(res, 200, { ok: true, deleted })
      }

      // GET /history — upgrade history, newest first (read-only for the plugin).
      if (method === 'GET' && sub === 'history') {
        return json(res, 200, { ok: true, history: await enrichedHistory(await listHistory()) })
      }

      // POST /check — read-only scan in background, tracked in task.json.
      if (method === 'POST' && sub === 'check') {
        const started = await startCheck()
        return json(res, 200, { ok: true, started })
      }

      // GET /task — progress of a background scan.
      if (method === 'GET' && sub === 'task') {
        return json(res, 200, { ok: true, task: await readJson(TASK_FILE, { status: 'idle' }) })
      }

      // POST /restart — restart DSH (boot then performs the usual update decision).
      if (method === 'POST' && sub === 'restart') {
        await setTask({ status: 'restart-pending', action: 'restart', log: [] })
        log('settings page requested restart')
        const launchInfo = await scheduleRestart(1500)
        return json(res, 200, { ok: true, message: 'restart scheduled', launchMode: launchInfo?.mode })
      }

      // GET /probe — read-only restart mechanism description.
      if (method === 'GET' && sub === 'probe') {
        return json(res, 200, { ok: true, probe: await probeRestart() })
      }

      return json(res, 404, { ok: false, error: `no route ${method} /${sub}` })
    } catch (e) {
      try { return json(res, 500, { ok: false, error: String(e?.stack || e) }) } catch {}
    }
  }
}
