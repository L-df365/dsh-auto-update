// Upgrade history — an append-only journal of every real version change.
//
// Writers: only the SCRIPT (boot / CLI) appends a record when a version change
// is attempted, with its outcome (ok / failed / rolled-back / up-to-date /
// switched). Readers: the settings-page plugin only READS it to show what
// happened and to offer one-click restore to any historical version. The plugin
// never generates history.
//
// This is deliberately NOT the same thing as the per-version update logs in
// logs.mjs: those are a human-readable trace kept per DSH version. History is
// structured (jsonl), one line per operation, newest last, so it can drive the
// "restore to a previous version" feature and the failure hint.

import fsp from 'node:fs/promises'
import { HISTORY_FILE, HISTORY_KEEP } from './config.mjs'
import { DRY } from './util.mjs'

/**
 * Append one history entry. Never throws: history must never break an update.
 * entry: { from, to, line, label, result, type?, dshChanged?, pluginsChanged?,
 *          pluginChanges?, error?, plugins? }
 */
export async function appendHistory(entry) {
  if (DRY) return
  const rec = {
    at: new Date().toISOString(),
    from: entry.from ?? null,
    to: entry.to ?? null,
    line: entry.line ?? null,
    label: entry.label ?? null,
    result: entry.result ?? 'unknown',
    ...(entry.type ? { type: entry.type } : {}),
    ...(entry.dshChanged !== undefined ? { dshChanged: !!entry.dshChanged } : {}),
    ...(entry.pluginsChanged !== undefined ? { pluginsChanged: !!entry.pluginsChanged } : {}),
    ...(entry.pluginChanges?.length ? { pluginChanges: entry.pluginChanges } : {}),
    ...(entry.error ? { error: String(entry.error).slice(-400) } : {}),
    ...(entry.plugins ? { plugins: entry.plugins } : {}),
  }
  try {
    await fsp.mkdir(HISTORY_FILE.replace(/\/[^/]+$/, ''), { recursive: true })
    await fsp.appendFile(HISTORY_FILE, JSON.stringify(rec) + '\n')
    await pruneHistory()
  } catch {
    // best-effort only
  }
  return rec
}

/** Read history newest-first: [{ at, from, to, line, label, result, error? }]. */
export async function listHistory() {
  let text = ''
  try { text = await fsp.readFile(HISTORY_FILE, 'utf8') } catch { return [] }
  const out = []
  for (const line of text.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      const o = JSON.parse(s)
      if (o && typeof o === 'object' && o.at) {
        // Legacy entries wrote from === to for plugin-only updates without a
        // type; normalize on read so old records don't look like fake DSH swaps.
        if (o.type === undefined && o.from && o.from === o.to && o.result === 'ok') {
          o.type = 'plugins'
          o.dshChanged = false
          o.pluginsChanged = true
        }
        out.push(o)
      }
    } catch { /* skip a torn line */ }
  }
  return out.reverse() // newest first
}

/** Keep only the newest N entries. Returns number of entries removed. */
export async function pruneHistory(keep = HISTORY_KEEP) {
  const n = Math.trunc(Number(keep))
  const limit = Number.isFinite(n) && n > 0 ? n : HISTORY_KEEP
  const entries = await listHistory() // newest first
  if (entries.length <= limit) return 0
  const kept = entries.slice(0, limit).reverse() // back to chronological
  if (DRY) return entries.length - limit
  try {
    await fsp.writeFile(HISTORY_FILE, kept.map(e => JSON.stringify(e) + '\n').join(''))
  } catch { return 0 }
  return entries.length - limit
}

/** Clear history entirely (user action). */
export async function clearHistory() {
  if (DRY) return
  try { await fsp.writeFile(HISTORY_FILE, '') } catch {}
}
