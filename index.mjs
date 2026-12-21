// Cordis host half of dsh-version-manager.
//
// Two responsibilities:
//   1. Mount the same-origin JSON API consumed by the settings page (client.js)
//      via ctx.inject(['webServer'], ...). The API itself only spawns the
//      detached CLI; it holds no heavy state, so DSH stays easy to update.
//   2. On each DSH boot, fire ONE detached boot run. Detection always happens;
//      whether a swap follows is decided by autoUpdate + the chosen line
//      (the CLI enforces the once-per-boot guard itself).
//
// The browser half contributes a `settings.section` where the user can pick
// strategy / keep-versions / auto-check and trigger check/update/restart.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { API_PREFIX } from './lib/config.mjs'
import { makeApiHandler } from './lib/http-api.mjs'
import { spawnDetached } from './lib/detached.mjs'

const name = 'version-manager'
const inject = []
const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.join(HERE, 'bin', 'dsh-version-manager.mjs')

let fired = false

function fireAutoUpdate() {
  if (fired) return
  fired = true
  try {
    // `boot` is the ONLY place a version swap runs. It always detects, then
    // acts on a settings-page pick or the autoUpdate strategy.
    // It runs in its own cgroup so the web restart it triggers cannot kill it.
    spawnDetached([CLI, 'boot'], 'dsh-version-manager boot')
  } catch {
    // Never break DSH boot because of the updater.
  }
}

function apply(ctx) {
  // 1) Settings-page API. Wait until webServer actually exists: plugins load
  //    before the browser half publishes it (same pattern as shipped plugins).
  try {
    ctx.inject(['webServer'], (scoped) => {
      const server = scoped.webServer
      const handler = makeApiHandler()
      scoped.effect(
        () => server.register({ kind: 'prefix', path: API_PREFIX, handler }),
        'version-manager: settings API',
      )
      ctx.logger?.info?.(`version-manager: settings API mounted at ${API_PREFIX}`)
    })
  } catch {
    // In a non-web composition there is no webServer; auto-update still works.
  }

  // 2) Boot-time detect + optional auto-update (guarded by boot id in the CLI).
  fireAutoUpdate()
}

export { name, inject, apply }
