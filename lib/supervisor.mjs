// Cross-platform, evidence-driven discovery of HOW DSH is supervised.
//
// Design rules:
//   1. No hardcoded "it must be systemd". Every adapter declares its own
//      evidence and its own restart command; the strongest evidence wins.
//   2. Explicit config beats guessing. Any platform / supervisor / custom
//      launcher can be handled by writing restart.json — no code change.
//   3. Everything observable is reported (confidence + evidence + command) so
//      the settings page can show *why* and the user can correct it.
//   4. Process introspection works on Linux / macOS / Windows. When the OS
//      cannot tell us, we use the invocation captured from inside DSH itself.
//
// This layer replaces the old Linux-only `/proc` + `systemctl` probe. It is
// intentionally dependency-light: only Node builtins + util.run.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

import {
  VM_HOME, DSH_BIN, WEB_PORT, WEB_UNIT, HOME,
} from './config.mjs'
import { run, readJson, writeJson, log, DRY } from './util.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const RUNNER = path.join(HERE, '..', 'bin', 'restart-runner.mjs')
export const OVERRIDE_FILE = path.join(VM_HOME, 'restart.json')
export const LAUNCH_FILE = path.join(VM_HOME, 'launch-info.json')

const PLATFORM = process.platform
const IS_WIN = PLATFORM === 'win32'
const IS_MAC = PLATFORM === 'darwin'
const UID = typeof process.getuid === 'function' ? process.getuid() : 0
const SAFE_ENV = /^(HOME|USER|PATH|DSH_|NODE_|NPM_|DISPLAY|XDG_|DBUS_|LANG|LC_|TERM)/i

export function busEnv(extra = {}) {
  if (IS_WIN) return { ...process.env, ...extra }
  const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${UID}`
  return {
    ...process.env,
    XDG_RUNTIME_DIR: runtime,
    DBUS_SESSION_BUS_ADDRESS:
      process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=${path.join(runtime, 'bus')}`,
    ...extra,
  }
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)) }

async function probe(cmd, args, opts = {}) {
  try {
    const r = await run(cmd, args, { timeout: opts.timeout || 6000, env: opts.env || {} })
    return { code: r.code, stdout: r.stdout || '', stderr: r.stderr || '' }
  } catch (e) {
    return { code: 127, stdout: '', stderr: String(e) }
  }
}

function parseKeyVals(text) {
  const out = {}
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).trim()
  }
  return out
}

/** Split a POSIX-style command line, honouring simple quotes. */
function shellSplit(s) {
  const out = []
  let cur = '', quote = null
  for (const ch of String(s || '')) {
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
    } else if (ch === '"' || ch === "'") quote = ch
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = '' } }
    else cur += ch
  }
  if (cur) out.push(cur)
  return out
}

function envArrayToObject(arr) {
  const out = {}
  for (const item of arr || []) {
    const i = item.indexOf('=')
    if (i > 0) out[item.slice(0, i)] = item.slice(i + 1)
  }
  return out
}

function pickSafeEnv(env) {
  const out = {}
  for (const [k, v] of Object.entries(env || {})) {
    if (SAFE_ENV.test(k)) out[k] = v
  }
  return out
}

/** Is the DSH web port reachable? Pure TCP — no PID namespace dependency. */
export function portOpen(port = WEB_PORT, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port })
    let done = false
    const finish = (v) => {
      if (done) return
      done = true
      try { sock.destroy() } catch {}
      resolve(v)
    }
    sock.setTimeout(1500)
    sock.once('connect', () => finish(true))
    sock.once('error', () => finish(false))
    sock.once('timeout', () => finish(false))
  })
}

/** Best-effort PID serving a TCP port, using whatever the OS provides. */
export async function portOwner(port = WEB_PORT) {
  if (IS_WIN) {
    const r = await probe('netstat', ['-ano', '-p', 'TCP'])
    const line = r.stdout.split('\n').find(l =>
      new RegExp(`:${port}\\s+.*LISTENING`, 'i').test(l))
    const m = line?.match(/(\d+)\s*$/)
    return m ? Number(m[1]) : null
  }
  if (IS_MAC) {
    const r = await probe('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])
    const m = r.stdout.match(/\d+/)
    return m ? Number(m[0]) : null
  }
  const ss = await probe('ss', ['-ltnp'])
  const m = ss.stdout.split('\n').find(l => l.includes(`:${port} `))?.match(/pid=(\d+)/)
  if (m) return Number(m[1])
  const f = await probe('fuser', ['-n', 'tcp', String(port)])
  const fm = f.stdout.match(/\d+/)
  return fm ? Number(fm[0]) : null
}

async function cmdlineOf(pid) {
  if (!pid) return null
  if (IS_WIN) {
    const ps = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object -ExpandProperty CommandLine`
    const r = await probe('powershell', ['-NoProfile', '-Command', ps])
    return r.code === 0 && r.stdout.trim() ? shellSplit(r.stdout.trim()) : null
  }
  try {
    const raw = await fsp.readFile(`/proc/${pid}/cmdline`, 'utf8')
    const a = raw.split('\0').filter(Boolean)
    if (a.length) return a
  } catch {}
  const r = await probe('ps', ['-o', 'command=', '-p', String(pid)])
  return r.code === 0 && r.stdout.trim() ? shellSplit(r.stdout.trim()) : null
}

async function cwdOf(pid) {
  if (!pid) return null
  if (IS_WIN) {
    const ps = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object -ExpandProperty ExecutablePath`
    const r = await probe('powershell', ['-NoProfile', '-Command', ps])
    return r.code === 0 && r.stdout.trim() ? path.dirname(r.stdout.trim()) : null
  }
  try { return (await fsp.readFile(`/proc/${pid}/cwd`, 'utf8')).trim() || null } catch {}
  if (IS_MAC) {
    const r = await probe('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-F', 'n'])
    const m = r.stdout.match(/^n(.+)$/m)
    return m ? m[1] : null
  }
  return null
}

async function envOf(pid) {
  if (!pid) return []
  if (!IS_WIN) {
    try {
      return (await fsp.readFile(`/proc/${pid}/environ`, 'utf8')).split('\0').filter(Boolean)
    } catch {}
  }
  if (IS_MAC) {
    const r = await probe('ps', ['eww', '-o', 'command=', '-p', String(pid)])
    return r.stdout.match(/(\w+=\S*)/g)?.filter(e => SAFE_ENV.test(e)) || []
  }
  return []
}

/**
 * Capture how DSH was launched from *inside* the DSH process. This is the
 * portable fallback: Node's process object is identical on every platform,
 * so we never need to scrape a foreign process for its cmdline.
 */
export async function recordSelfLaunch(force = false) {
  const existing = await readJson(LAUNCH_FILE, null)
  if (existing?.source === 'self' && !force) return existing
  const rec = {
    pid: process.pid,
    cmdline: [process.execPath, ...process.argv.slice(1)],
    cwd: process.cwd(),
    env: pickSafeEnv(process.env),
    capturedAt: new Date().toISOString(),
    source: 'self',
  }
  await writeJson(LAUNCH_FILE, rec)
  return rec
}

// ---------------------------------------------------------------------------
// Adapters. Each one answers: "am I present?" and "how do I restart?"
// ---------------------------------------------------------------------------

const ADAPTERS = [
  {
    id: 'systemd-user',
    label: 'systemd 用户服务',
    platforms: ['linux'],
    async detect(ctx) {
      const units = ctx.config.unit ? [ctx.config.unit] : [WEB_UNIT, 'dsh.service']
      const props = ['MainPID', 'ActiveState', 'SubState', 'InvocationID', 'ControlGroup']
      for (const unit of units) {
        const r = await run('systemctl', ['--user', 'show', unit, ...props.flatMap(p => ['-p', p])], {
          timeout: 8000, env: busEnv(),
        })
        if (r.code !== 0) continue
        const info = parseKeyVals(r.stdout)
        if (info.ActiveState !== 'active' || !(Number(info.MainPID) > 0)) continue
        const selfInv = process.env.INVOCATION_ID || null
        return {
          confidence: selfInv && selfInv === info.InvocationID ? 'high' : 'medium',
          evidence: { ...info, unit, selfInvocationMatches: !!selfInv && selfInv === info.InvocationID },
          // daemon-reload first so an edited unit file (e.g. --no-open) is
          // picked up; allowFail so a reload hiccup never blocks the restart.
          restart: {
            cmd: 'systemctl', args: ['--user', 'daemon-reload'], allowFail: true,
            then: { cmd: 'systemctl', args: ['--user', 'restart', unit] },
          },
        }
      }
      return null
    },
  },
  {
    id: 'launchd',
    label: 'launchd (macOS)',
    platforms: ['darwin'],
    async detect(ctx) {
      const labels = ctx.config.unit
        ? [ctx.config.unit]
        : ['dsh-web', 'com.dsh.web', 'com.deepseek.dsh-web']
      const r = await probe('launchctl', ['list'])
      if (r.code !== 0) return null
      for (const label of labels) {
        const line = r.stdout.split('\n').find(l => l.trim().split(/\s+/).pop() === label)
        if (!line) continue
        const pid = Number(line.trim().split(/\s+/)[0]) || null
        return {
          confidence: pid > 0 ? 'high' : 'low',
          evidence: { label, pid, line: line.trim() },
          restart: { cmd: 'launchctl', args: ['kickstart', '-k', `gui/${UID}/${label}`] },
        }
      }
      return null
    },
  },
  {
    id: 'pm2',
    label: 'PM2',
    platforms: ['linux', 'darwin', 'win32'],
    async detect() {
      const r = await probe('pm2', ['jlist'])
      if (r.code !== 0) return null
      let list
      try {
        const start = r.stdout.indexOf('[')
        list = JSON.parse(r.stdout.slice(start))
      } catch { return null }
      if (!Array.isArray(list)) return null
      const hit = list.find(p => /dsh.*web/i.test(p.name || '')) || list.find(p => /dsh/i.test(p.name || ''))
      if (!hit) return null
      return {
        confidence: 'high',
        evidence: { name: hit.name, pid: hit.pid, status: hit.pm2_env?.status || null },
        restart: { cmd: 'pm2', args: ['restart', String(hit.name)] },
      }
    },
  },
  {
    id: 'windows-service',
    label: 'Windows 服务',
    platforms: ['win32'],
    async detect(ctx) {
      const names = ctx.config.unit ? [ctx.config.unit] : ['dsh-web', 'dsh']
      for (const name of names) {
        const r = await probe('sc', ['query', name])
        if (r.code === 0 && /RUNNING/i.test(r.stdout)) {
          return {
            confidence: 'high',
            evidence: { name, state: 'RUNNING' },
            restart: {
              cmd: 'sc', args: ['stop', name], allowFail: true,
              then: { cmd: 'sc', args: ['start', name] },
            },
          }
        }
      }
      return null
    },
  },
  {
    id: 'windows-task',
    label: 'Windows 计划任务',
    platforms: ['win32'],
    async detect(ctx) {
      const names = ctx.config.unit ? [ctx.config.unit] : ['dsh-web', 'dsh']
      for (const name of names) {
        const r = await probe('schtasks', ['/Query', '/TN', name, '/FO', 'CSV'])
        if (r.code === 0 && /Running/i.test(r.stdout)) {
          return {
            confidence: 'medium',
            evidence: { name, state: 'Running' },
            restart: { cmd: 'schtasks', args: ['/Run', '/TN', name, '/F'] },
          }
        }
      }
      return null
    },
  },
  {
    id: 'direct',
    label: '直接启动',
    platforms: ['*'],
    async detect(ctx) {
      const port = ctx.config.port || WEB_PORT
      if (!await portOpen(port)) return null
      const pid = await portOwner(port)
      const live = pid ? await cmdlineOf(pid) : null
      const captured = ctx.config.launchInfo
      const cmdline = live || captured?.cmdline || [DSH_BIN, 'web', '--no-open']
      return {
        confidence: pid ? 'medium' : 'low',
        evidence: {
          port, pid,
          source: live ? 'os' : captured?.source ? `captured:${captured.source}` : 'fallback',
          container: !IS_WIN && (fs.existsSync('/.dockerenv') || !!process.env.container),
        },
        restart: {
          kind: 'relaunch',
          pid,
          cmdline,
          cwd: (pid ? await cwdOf(pid) : null) || captured?.cwd || HOME,
          env: (pid ? await envOf(pid) : []) .concat(
            Object.entries(pickSafeEnv(captured?.env || {})).map(([k, v]) => `${k}=${v}`),
          ),
        },
      }
    },
  },
]

function describeRestart(restart) {
  if (!restart) return '（无需重启，下次启动自动生效）'
  if (restart.kind === 'relaunch') {
    const pid = restart.pid ? `kill ${restart.pid} && ` : ''
    return `${pid}${shellSplit(restart.cmdline.join(' ')).join(' ')} (detached)`
  }
  const one = (s) => [s.cmd, ...s.args].join(' ')
  return restart.then ? `${one(restart)} && ${one(restart.then)}` : one(restart)
}

function normalize(adapter, result, ctx) {
  return {
    id: adapter.id,
    label: adapter.label,
    confidence: result.confidence || 'low',
    evidence: result.evidence || {},
    restart: result.restart || null,
    restartCommand: describeRestart(result.restart),
    port: ctx.config.port || WEB_PORT,
    config: ctx.config,
    // Backwards-compatible field consumed by the existing settings page.
    mode: adapter.id === 'systemd-user' ? 'systemd' : adapter.id === 'direct' ? 'direct' : adapter.id,
  }
}

function readEnvOverride() {
  const out = {}
  if (process.env.DSH_RESTART_CMD) out.restart = shellSplit(process.env.DSH_RESTART_CMD)
  if (process.env.DSH_SUPERVISOR) out.provider = process.env.DSH_SUPERVISOR
  if (process.env.DSH_WEB_UNIT) out.unit = process.env.DSH_WEB_UNIT
  if (process.env.DSH_WEB_PORT) out.port = Number(process.env.DSH_WEB_PORT)
  return out
}

/** Read-only, never throws. */
export async function detectSupervisor() {
  const override = await readJson(OVERRIDE_FILE, {}) || {}
  const envOverride = readEnvOverride()
  const config = { ...override, ...envOverride }
  const launchInfo = await readJson(LAUNCH_FILE, null)
  const ctx = { config, launchInfo }

  // 1) An explicit command is the ultimate escape hatch: no detection at all.
  if (Array.isArray(config.restart) && config.restart.length) {
    const then = Array.isArray(config.restartThen) && config.restartThen.length
      ? { cmd: config.restartThen[0], args: config.restartThen.slice(1) }
      : null
    const restart = { cmd: config.restart[0], args: config.restart.slice(1), then }
    return {
      id: 'custom', label: '自定义重启命令', confidence: 'explicit',
      evidence: {
        source: envOverride.restart ? 'env:DSH_RESTART_CMD' : OVERRIDE_FILE,
        command: config.restart.join(' '),
      },
      restart, restartCommand: describeRestart(restart),
      port: config.port || WEB_PORT, config, mode: 'custom',
    }
  }

  const candidates = ADAPTERS.filter(a =>
    (a.platforms.includes('*') || a.platforms.includes(PLATFORM)) &&
    (!config.provider || config.provider === 'auto' || a.id === config.provider))

  // 2) A named provider was requested explicitly — trust it even if evidence
  //    is weak, but still report what we found.
  const candidatesTried = []
  let weak = null
  for (const adapter of candidates) {
    let result = null
    try { result = await adapter.detect(ctx) } catch (e) { result = null }
    if (!result) continue
    const norm = normalize(adapter, result, ctx)
    candidatesTried.push(norm)
    if (config.provider && config.provider !== 'auto') return norm
    if (norm.confidence === 'high') return norm
    if (!weak) weak = norm
  }
  if (weak) return weak

  return {
    id: 'none', label: '未检测到运行中的 DSH', confidence: 'high',
    evidence: { platform: PLATFORM, tried: candidates.map(a => a.id) },
    restart: null, restartCommand: describeRestart(null),
    port: config.port || WEB_PORT, config, mode: 'none',
  }
}

// ---------------------------------------------------------------------------
// Execution. All commands are spawned as argv arrays — no `sh -c` string
// building, so paths with spaces and Windows behave correctly.
// ---------------------------------------------------------------------------

async function execStep(step, env) {
  const r = await run(step.cmd, step.args, { timeout: 20000, env })
  if (r.code !== 0 && !step.allowFail) {
    return { ok: false, error: `${step.cmd} exited ${r.code}: ${r.stderr.trim() || r.stdout.trim()}` }
  }
  if (step.then) return execStep(step.then, env)
  return { ok: true }
}

async function relaunch(spec, env) {
  if (spec.pid) {
    try { process.kill(spec.pid, 'SIGTERM') } catch {}
    await delay(1200)
  }
  const args = spec.cmdline?.length ? spec.cmdline : [DSH_BIN, 'web', '--no-open']
  const merged = { ...pickSafeEnv(spec.env ? envArrayToObject(spec.env) : {}), ...env }
  const child = spawn(args[0], args.slice(1), {
    cwd: spec.cwd || HOME,
    env: { ...process.env, ...merged },
    detached: !IS_WIN,
    stdio: 'ignore',
    windowsHide: IS_WIN,
  })
  child.unref()
  return { ok: true, scheduled: true }
}

/** Execute a plan produced by `buildPlan()`. Used by the detached runner. */
export async function executePlan(plan) {
  const env = plan.env || {}
  if (plan.relaunch) return relaunch(plan.relaunch, env)
  for (const step of plan.steps || []) {
    const r = await execStep(step, env)
    if (!r.ok) return r
  }
  return { ok: true }
}

/** Build the delayed-restart plan and return it together with detection info. */
export async function buildRestartPlan(delayMs = 2500, given = null) {
  const sup = given || await detectSupervisor()
  if (!sup.restart) return { supervisor: sup, plan: null }
  const plan = {
    steps: sup.restart.kind === 'relaunch' ? [] : [sup.restart],
    relaunch: sup.restart.kind === 'relaunch' ? sup.restart : null,
    env: pickSafeEnv(busEnv()),
  }
  return { supervisor: sup, plan }
}

/** Schedule a detached restart. Returns a compact view for the UI. */
export async function scheduleRestart(delayMs = 2500) {
  const { supervisor, plan } = await buildRestartPlan(delayMs)
  const view = {
    mode: supervisor.mode, provider: supervisor.id, label: supervisor.label,
    confidence: supervisor.confidence, restartCommand: supervisor.restartCommand,
  }
  if (!plan) {
    log('no running DSH detected; new version will load on next start')
    return view
  }
  if (DRY) {
    log(`DRY-RUN would restart via: ${supervisor.restartCommand}`)
    return view
  }
  log(`scheduling restart (${supervisor.label}, confidence=${supervisor.confidence}): ${supervisor.restartCommand}`)
  try {
    const node = process.execPath
    const runnerArgs = [RUNNER, String(Math.max(0, delayMs)), JSON.stringify(plan)]
    const plain = () => {
      try {
        const child = spawn(node, runnerArgs, {
          detached: !IS_WIN,
          stdio: 'ignore',
          windowsHide: IS_WIN,
          env: { ...process.env },
        })
        child.unref()
      } catch (e) { log(`restart schedule failed: ${e}`) }
    }
    // On Linux `scheduleRestart` is often called from the boot task, which
    // itself runs inside a transient systemd unit. A plain child would be
    // killed when that unit's main process exits, so give the delayed runner
    // its own transient unit (survives the caller), falling back to plain.
    if (PLATFORM === 'linux') {
      let settled = false
      const c = spawn('systemd-run', [
        '--user', '--collect',
        '--property=Description=DSH version manager restart',
        node, ...runnerArgs,
      ], { detached: true, stdio: 'ignore', env: busEnv() })
      c.once('error', () => { if (!settled) { settled = true; plain() } })
      c.once('close', (code) => { if (code !== 0 && !settled) { settled = true; plain() } })
      c.unref()
    } else {
      plain()
    }
  } catch (e) {
    log(`restart schedule failed: ${e}`)
  }
  return view
}

/** Restart immediately (CLI use). */
export async function restartNow() {
  const sup = await detectSupervisor()
  // Return a compact view only — never echo the environment into logs/UI.
  const view = {
    mode: sup.mode, provider: sup.id, label: sup.label,
    confidence: sup.confidence, restartCommand: sup.restartCommand,
  }
  if (!sup.restart) return { ok: true, skipped: true, reason: 'no running DSH', launch: view }
  if (DRY) return { ok: true, dry: true, launch: view }
  const { plan } = await buildRestartPlan(0, sup)
  const r = await executePlan(plan)
  return { ...r, launch: view }
}
