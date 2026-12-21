// Restart facade — kept stable for the settings page and the CLI.
//
// All platform-specific discovery now lives in ./supervisor.mjs. This file
// only adapts the rich supervisor result to the older, flat shape that the
// UI already understands (`launch.mode`), plus adds the new fields
// (`provider`, `label`, `evidence`, `restartCommand`) for transparency.

import { WEB_PORT, DSH_BIN, API_PREFIX } from './config.mjs'
import { currentVersion } from './core.mjs'
import { readJson } from './util.mjs'
import {
  detectSupervisor, scheduleRestart as supSchedule, restartNow as supRestart,
  portOpen, LAUNCH_FILE,
} from './supervisor.mjs'

export { scheduleRestart, restartNow } from './supervisor.mjs'

/** Flat, backwards-compatible view of the detected launch mode. */
export async function detectLaunchMode() {
  const sup = await detectSupervisor()
  const ev = sup.evidence || {}
  return {
    mode: sup.mode,
    // New fields — let the UI explain *why* this mechanism was chosen.
    provider: sup.id,
    label: sup.label,
    confidence: sup.confidence,
    evidence: ev,
    restartCommand: sup.restartCommand,
    // Old fields — preserved so nothing downstream breaks.
    unit: ev.unit || ev.label || ev.name || null,
    active: sup.mode !== 'none',
    subState: ev.SubState || null,
    mainPid: Number(ev.MainPID) || Number(ev.pid) || null,
    invocationId: ev.InvocationID || null,
    controlGroup: ev.ControlGroup || null,
    startedAt: ev.ExecMainStartTimestamp || null,
    portOpen: sup.mode === 'direct' ? true : null,
    portOwnerPid: Number(ev.pid) || null,
    portMatchesService: !!(ev.MainPID && ev.pid && Number(ev.MainPID) === Number(ev.pid)),
    selfInService: !!ev.selfInvocationMatches,
    selfInvocationId: process.env.INVOCATION_ID || null,
    selfJournalStream: process.env.JOURNAL_STREAM || null,
  }
}

/** Read-only: full probe of the restart mechanism + launch mode. */
export async function probeRestart() {
  const launch = await detectLaunchMode()
  return {
    launch,
    provider: launch.provider,
    label: launch.label,
    restartCommand: launch.restartCommand,
    evidence: launch.evidence,
    command: launch.restartCommand,
    strategy: 'npm install -g @deepseek-ai/dsh@<version>, restore plugin manifest, then restart using the detected supervisor',
    editsServiceFile: false,
    platform: process.platform,
    port: launch.evidence?.port || WEB_PORT,
    apiPrefix: API_PREFIX,
    activeVersion: await currentVersion().catch(() => null),
    nodeBin: DSH_BIN,
    launchInfo: await readJson(LAUNCH_FILE, null),
  }
}

export { portOpen }
