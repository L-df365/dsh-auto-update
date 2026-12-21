#!/usr/bin/env node
// Detached one-shot restart runner.
//
// Spawned by the supervisor layer with:
//   node restart-runner.mjs <delayMs> <jsonPlan>
//
// It waits `delayMs` (so the HTTP response can flush before DSH dies), then
// executes the restart plan. Using a Node timer instead of `sleep` + `sh -c`
// keeps this piece platform-independent — the same file runs on Linux, macOS
// and Windows.

import { executePlan } from '../lib/supervisor.mjs'

const [delayArg, planArg] = process.argv.slice(2)
const delay = Math.max(0, Number(delayArg) || 0)

let plan
try {
  plan = JSON.parse(planArg || '{}')
} catch (e) {
  process.stderr.write(`restart-runner: bad plan: ${e}\n`)
  process.exitCode = 1
}

if (plan) {
  await new Promise(r => setTimeout(r, delay))
  try {
    const result = await executePlan(plan)
    if (!result.ok) {
      process.stderr.write(`restart-runner: ${result.error || 'restart failed'}\n`)
      process.exitCode = 1
    }
  } catch (e) {
    process.stderr.write(`restart-runner: ${e?.stack || e}\n`)
    process.exitCode = 1
  }
}
