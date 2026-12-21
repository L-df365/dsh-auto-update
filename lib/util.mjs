import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { MANAGER_LOG, NPM, NODE_ROOT, NODE, PROFILE_DIR } from './config.mjs'

// Snapshotted at load time. CLI sets globalThis.__DSM_DRY__ BEFORE importing
// any lib module (see bin/), so this is correct there. HTTP/boot never set it.
export const DRY = globalThis.__DSM_DRY__ === true

export function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`
  try { fs.appendFileSync(MANAGER_LOG, line + '\n') } catch {}
  process.stdout.write(line + '\n')
}

// Keep `npm install -g` targeting the Node prefix that owns the running DSH.
// npm/pnpm launchers are `#!/usr/bin/env node`, so their PATH must start with
// that prefix — a foreign Node (e.g. a host shell's v22) breaks the install
// and can even drop bin/dsh. Works for nvm / system / Homebrew / Windows.
export function toolEnv(extra = {}) {
  const pathKey = Object.keys(process.env).find(k => k.toLowerCase() === 'path') || 'PATH'
  const binDirs = [...new Set([
    path.join(NODE_ROOT, 'bin'),
    path.dirname(NODE),
  ])]
  const env = {
    NPM_CONFIG_PREFIX: NODE_ROOT,
    [pathKey]: [...binDirs, process.env[pathKey] || ''].filter(Boolean).join(path.delimiter),
  }
  // A host-injected NODE_OPTIONS --require shim can corrupt npm's launcher.
  if (/workbuddy/i.test(process.env.NODE_OPTIONS || '')) env.NODE_OPTIONS = ''
  return { ...env, ...extra }
}

export async function run(cmd, args, opts = {}) {
  const { timeout = 60000, env = {}, cwd, mutates = false } = opts
  if (DRY && mutates) {
    log(`DRY-RUN would execute: ${cmd} ${args.join(' ')}`)
    return { code: 0, stdout: '', stderr: '' }
  }
  return await new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...toolEnv(env) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: 127, stdout, stderr: stderr + String(err) }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }) })
  })
}

const dirOf = (file) => path.dirname(file)

export async function writeJson(file, obj) {
  if (DRY) { log(`DRY-RUN would write ${file}`); return }
  await fsp.mkdir(dirOf(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  await fsp.writeFile(tmp, JSON.stringify(obj, null, 2) + '\n')
  await fsp.rename(tmp, file)
}

export async function readJson(file, fallback = null) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')) }
  catch { return fallback }
}

let semver
try {
  semver = createRequire(path.join(PROFILE_DIR, 'package.json'))('semver')
} catch {
  semver = null
}

export function satisfies(version, range) {
  if (!range) return true
  if (semver) return semver.satisfies(version, range, { includePrerelease: true })
  return fallbackSatisfies(version, range)
}

function fallbackSatisfies(version, range) {
  return String(range).split('||').map(s => s.trim()).some(p => {
    if (p.startsWith('>=')) return cmp(version, p.slice(2).trim()) >= 0
    if (p.startsWith('<=')) return cmp(version, p.slice(2).trim()) <= 0
    if (p.startsWith('>')) return cmp(version, p.slice(1).trim()) > 0
    if (p.startsWith('<')) return cmp(version, p.slice(1).trim()) < 0
    if (p.startsWith('~')) { const b = p.slice(1).trim(); return cmp(version, b) >= 0 && sameMinor(version, b) }
    if (p.startsWith('^')) { const b = p.slice(1).trim(); return cmp(version, b) >= 0 && sameMajor(version, b) }
    return cmp(version, p) === 0
  })
}
function parse(v) {
  const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || '' } : { major: 0, minor: 0, patch: 0, pre: '' }
}
function cmp(a, b) {
  const x = parse(a), y = parse(b)
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] - y[k]
  if (!x.pre && y.pre) return 1
  if (x.pre && !y.pre) return -1
  return x.pre < y.pre ? -1 : x.pre > y.pre ? 1 : 0
}
const sameMajor = (v, b) => parse(v).major === parse(b).major
const sameMinor = (v, b) => sameMajor(v, b) && parse(v).minor === parse(b).minor

// semver-ish descending compare used across modules.
export function cmpVerDesc(a, b) {
  const x = parse(a), y = parse(b)
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return y[k] - x[k]
  if (!x.pre && y.pre) return -1
  if (x.pre && !y.pre) return 1
  return y.pre.localeCompare(x.pre)
}

export { NPM }
