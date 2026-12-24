import { run, satisfies, log, DRY } from './util.mjs'
import { T, DSH_PACKAGE } from './config.mjs'

// Peer packages in the DSH scope whose name starts with `dsh-` track the DSH
// version exactly. This is the authoritative static compatibility signal.
// The scope is derived from DSH_PACKAGE instead of hardcoding two bundle names
// (dsh-llm / dsh-commands): if DSH adds/renames a bundle, every plugin that
// declares it as a peer is picked up automatically, so this works for anyone
// regardless of which bundles their DSH version ships. `cordis` is an
// independent framework whose version does not map 1:1 to DSH, so it is
// naturally excluded by the scope check.
const DSH_SCOPE = DSH_PACKAGE.includes('/')
  ? DSH_PACKAGE.slice(0, DSH_PACKAGE.indexOf('/') + 1)
  : ''

function isDshVersionPeer(name) {
  if (!name) return false
  if (name === DSH_PACKAGE) return true
  return DSH_SCOPE ? name.startsWith(`${DSH_SCOPE}dsh-`) : name.startsWith('dsh-')
}

async function npmView(args) {
  const r = await run('npm', ['view', ...args, '--json'], { timeout: T.npmQuery })
  if (r.code !== 0) return null
  try { return JSON.parse(r.stdout) } catch { return null }
}

function asArray(v) {
  if (v == null) return []
  return Array.isArray(v) ? v : [v]
}

/** List all published versions, newest first (semver-ish reverse). */
export async function versionsOf(pkg) {
  const raw = await npmView([pkg, 'versions'])
  if (!raw) return []
  const versions = asArray(raw)
  return versions.sort((a, b) => cmpVer(b, a))
}

/** Metadata needed to decide if a plugin version fits a DSH version.
 *  One npm view call fetching both fields keeps check fast. */
export async function metaOf(pkg, version) {
  const spec = `${pkg}@${version}`
  const raw = await npmView([spec, 'peerDependencies', 'engines'])
  // npm returns an object when one field is requested, or an array of values
  // for multiple fields; normalize both shapes.
  let peers = {}, eng = {}
  if (Array.isArray(raw)) {
    peers = raw[0] && typeof raw[0] === 'object' ? raw[0] : {}
    eng = raw[1] && typeof raw[1] === 'object' ? raw[1] : {}
  } else if (raw && typeof raw === 'object') {
    peers = raw.peerDependencies && typeof raw.peerDependencies === 'object' ? raw.peerDependencies : {}
    eng = raw.engines && typeof raw.engines === 'object' ? raw.engines : {}
  }
  return { version, peers, engines: eng }
}

/**
 * Decide if a plugin version is compatible with a target DSH version.
 * Rules:
 *  - engines.dsh range, if declared, must include the DSH version
 *  - every canary peer that is declared must include the DSH version
 *  - if no signal is declared at all, treat as compatible (older plugins)
 */
export function isCompatible(dshVersion, meta) {
  const engDsh = meta.engines?.dsh
  if (engDsh && !satisfies(dshVersion, engDsh)) return false
  let signals = 0
  for (const [name, range] of Object.entries(meta.peers || {})) {
    if (!isDshVersionPeer(name)) continue
    signals++
    if (!satisfies(dshVersion, range)) return false
  }
  return true
}

/**
 * Pick the newest plugin version compatible with dshVersion.
 * `excluded` holds versions tagged incompatible by a real load test; they are
 * skipped so the same bad version is never probed/tested twice.
 */
export async function pickCompatibleVersion(pkg, dshVersion, maxProbe = 12, excluded = []) {
  const versions = (await versionsOf(pkg)).filter(v => !excluded.includes(v))
  if (!versions.length) return null
  if (DRY) return versions[0] // avoid 12 network probes in dry-run
  let probed = 0
  for (const v of versions) {
    if (probed++ >= maxProbe) break
    const meta = await metaOf(pkg, v)
    if (isCompatible(dshVersion, meta)) return v
  }
  return null
}

function cmpVer(a, b) {
  const pa = parse(a), pb = parse(b)
  for (const k of ['major', 'minor', 'patch']) if (pa[k] !== pb[k]) return pa[k] - pb[k]
  if (!pa.pre && pb.pre) return 1
  if (pa.pre && !pb.pre) return -1
  return pa.pre < pb.pre ? -1 : pa.pre > pb.pre ? 1 : 0
}
function parse(v) {
  const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || '' } : { major: 0, minor: 0, patch: 0, pre: '' }
}

/**
 * Newest non-alpha DSH version.
 * npm's `latest` dist-tag can lag behind a newer rc published under `next`
 * (e.g. latest=0.3.0-rc.4 while next=0.3.0-rc.5). The "latest DSH" line must
 * never sit below `full`, which walks the full version list, so derive the
 * newest stable/rc from the version list itself, excluding alpha previews
 * (those belong to the alpha line). Accepts a pre-fetched list to save a query.
 */
export async function latestDshVersion(all) {
  const versions = all && all.length ? all : await versionsOf(DSH_PACKAGE)
  const stable = versions.find(v => !/-alpha[.\-]/.test(v))
  if (stable) return stable
  const raw = await npmView([DSH_PACKAGE, 'version'])
  return typeof raw === 'string' ? raw.trim() : null
}

/**
 * Version behind npm's `alpha` dist-tag.
 * The old logic picked the newest prerelease string, but `rc` is also a
 * prerelease and sorts above `alpha` — so it returned the stable `latest`
 * rc and the alpha line silently collapsed to "no preview available".
 * Read the tag itself; fall back to the newest explicit alpha only.
 */
export async function latestPrerelease() {
  const tags = await npmView(['@deepseek-ai/dsh', 'dist-tags'])
  if (tags && typeof tags === 'object' && !Array.isArray(tags)) {
    const a = tags.alpha
    if (typeof a === 'string' && a.trim()) return a.trim()
  }
  const all = await versionsOf('@deepseek-ai/dsh')
  return all.find(v => /-alpha[.\-]/.test(v)) || all.find(v => /-(alpha|beta|rc)\b/.test(v)) || null
}

/** All published DSH versions, newest first. */
export async function versionsOfDsh() {
  return await versionsOf('@deepseek-ai/dsh')
}
