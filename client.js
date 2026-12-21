/**
 * dsh-version-manager — browser half.
 *
 * A hand-written ModuleLoader bundle (no build step) contributing one
 * `settings.section`. Two-way parameter passing:
 *   script -> page: GET /status shows the 3 recommendation lines + plugin
 *                   compatibility, produced by the CLI/boot script (scan).
 *   page  -> script: picking a line only writes intent + triggers a restart;
 *                   the real swap runs at boot (control/execution separated).
 *
 * Strategy is bound to a line (shown as its description) — no separate
 * strategy dropdown. Includes a search box for any published DSH version,
 * three auto-update switches (select-all / DSH / plugins), log retention,
 * and failure hints from update logs.
 */
window.__ModuleLoader__.load({
  id: 'dsh-version-manager',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { createElement: h, useState, useEffect, useRef, useCallback } = React

    const NS = 'settings.versionManager'
    const API = (() => {
      try { return new URL('api/dsh-version-manager', document.baseURI).pathname }
      catch { return '/api/dsh-version-manager' }
    })()
    const inject = ['slots', 'locale']

    const DICT = {
      zh: {
        nav: '版本管理',
        title: 'DSH 版本管理',
        subtitle: '像普通软件一样的「检查更新」：选版本线 → 重启生效，附兼容判断与回退',
        currentVersion: '当前版本',
        defaultLine: '默认版本线',
        autoUpdate: '自动更新（全选）',
        dshUpdate: 'DSH 更新',
        pluginUpdate: '插件更新',
        autoHint: '版本线策略优先于开关：功能最全（插件优先）要求插件先对齐；仅 DSH 更新在 DSH 优先线（最新 DSH / 最新预览）下可忽略对齐。',
        logKeep: '更新日志保留（按版本）',
        launchMode: '启动方式',
        lastOp: '上次操作',
        lines: '推荐版本线（选中即设为默认并重启生效）',
        'line.dsh-latest': '最新 DSH',
        'line.full': '功能最全',
        'line.alpha': '最新预览',
        pluginCompat: '插件兼容',
        noCompat: 'DSH 将跳过',
        notAvailable: '暂无可选版本',
        useThis: '使用此版本',
        using: '当前默认',
        searchTitle: '切换到任意版本（搜索）',
        searchPh: '输入版本号，如 0.3.0-rc.1',
        search: '切换',
        activity: '执行状态',
        updateLogs: '更新日志',
        noLogs: '（暂无日志）',
        viewLog: '查看',
        history: '升级历史',
        historyDsh: 'DSH 版本更新',
        historyPlugins: '插件更新',
        noHistory: '（暂无记录）',
        restore: '恢复此版本',
        result_ok: '成功', result_failed: '失败', result_rolled_back: '已回退',
        result_rollback_failed: '回退失败', result_up_to_date: '无需更新', result_switched: '已切换',
        historyHint: '每次版本变更由脚本自动记录；DSH 未变但插件更新时会单独标为「插件更新」。可一键恢复到历史版本（不改默认版本线）。',
        refresh: '刷新检测',
        restart: '重启',
        restartHint: '选版本线或切换版本 = 写入意图 + 重启 DSH；真正的替换在重启后的启动阶段执行，不会中断正在运行的脚本。重启会短暂断开会话；更新完成后页面会自动刷新，以加载新版本/新插件的完整功能。',
        restartCommand: '重启命令',
        restartCommandHint: '自动探测结果，可用 ~/.dsh/version-manager/restart.json 覆盖',
        failureHint: '上次更新失败？展开对应版本的日志查看原因。',
        idle: '空闲', running: '执行中', done: '完成', failed: '失败',
        saving: '保存中…', checking: '检测中…', restarting: '正在重启以应用…',
        waitReload: '正在重启并更新，完成后将自动刷新页面…', reloading: '更新完成，正在刷新页面…', reloadTimeout: '等待更新完成超时，请手动刷新页面。',
        'launch.systemd': '系统级（systemd）',
        'launch.direct': '直接启动（dsh web）',
        'launch.pm2': 'PM2 进程管理',
        'launch.launchd': 'launchd（macOS）',
        'launch.windows-service': 'Windows 服务',
        'launch.windows-task': 'Windows 计划任务',
        'launch.custom': '自定义重启命令',
        'launch.none': '未运行',
      },
      en: {
        nav: 'Version Manager',
        title: 'DSH Version Manager',
        subtitle: 'A normal "check for updates": pick a line, restart to apply — with compatibility + rollback',
        currentVersion: 'Current version',
        defaultLine: 'Default line',
        autoUpdate: 'Auto update (all)',
        dshUpdate: 'DSH update',
        pluginUpdate: 'Plugin update',
        autoHint: 'Line strategy outranks switches: Full featured (plugin-first) requires plugins aligned first; DSH-only on DSH-first lines (Latest DSH / Preview) ignores alignment.',
        logKeep: 'Update logs to keep (by version)',
        launchMode: 'Launch mode',
        lastOp: 'Last operation',
        lines: 'Recommended lines (select = set default + restart to apply)',
        'line.dsh-latest': 'Latest DSH',
        'line.full': 'Full featured',
        'line.alpha': 'Preview',
        pluginCompat: 'Plugin compatibility',
        noCompat: 'DSH will skip',
        notAvailable: 'No version available',
        useThis: 'Use this',
        using: 'Default',
        searchTitle: 'Switch to any version (search)',
        searchPh: 'e.g. 0.3.0-rc.1',
        search: 'Switch',
        activity: 'Activity',
        updateLogs: 'Update logs',
        noLogs: '(none)',
        viewLog: 'View',
        history: 'Upgrade history',
        historyDsh: 'DSH update',
        historyPlugins: 'Plugins updated',
        noHistory: '(none)',
        restore: 'Restore',
        result_ok: 'OK', result_failed: 'Failed', result_rolled_back: 'Rolled back',
        result_rollback_failed: 'Rollback failed', result_up_to_date: 'No change', result_switched: 'Switched',
        historyHint: 'Recorded by the script on every version change. Plugin-only updates are labelled separately. Restore any version without changing your default line.',
        refresh: 'Re-check',
        restart: 'Restart',
        restartHint: 'Selecting a line writes intent + restarts DSH; the real swap runs at boot, so no running script is interrupted. The page reloads automatically once the update finishes, so the new version/plugins are fully loaded.',
        restartCommand: 'Restart command',
        restartCommandHint: 'Auto-detected; override with ~/.dsh/version-manager/restart.json',
        failureHint: 'Last update failed? Open the matching version log to see why.',
        idle: 'Idle', running: 'Running', done: 'Done', failed: 'Failed',
        saving: 'Saving…', checking: 'Checking…', restarting: 'Restarting…',
        waitReload: 'Restarting and updating — the page will reload automatically when done…', reloading: 'Update finished, reloading…', reloadTimeout: 'Timed out waiting for the update — please reload the page manually.',
        'launch.systemd': 'System-level (systemd)',
        'launch.direct': 'Direct (dsh web)',
        'launch.pm2': 'PM2',
        'launch.launchd': 'launchd (macOS)',
        'launch.windows-service': 'Windows service',
        'launch.windows-task': 'Windows scheduled task',
        'launch.custom': 'Custom restart command',
        'launch.none': 'Not running',
      },
    }

    async function api(path, options = {}) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 15000)
      try {
        const res = await fetch(`${API}${path}`, {
          ...options, redirect: 'error', signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        })
        const text = await res.text()
        let data
        try { data = JSON.parse(text) } catch { data = { ok: false, error: text } }
        if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`)
        return data
      } finally { clearTimeout(timer) }
    }
    const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) })

    // Short-timeout probe used while DSH is restarting. During the gap the
    // socket is refused, so a failed fetch is expected and simply retried.
    async function probeTask() {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 3000)
      try {
        const res = await fetch(`${API}/task`, {
          cache: 'no-store', redirect: 'error', signal: ctrl.signal,
        })
        if (!res.ok) return null
        return await res.json()
      } catch { return null }
      finally { clearTimeout(timer) }
    }

    function Stat({ label, value }) {
      return h('div', { style: S.stat },
        h('div', { style: S.statLabel }, label),
        h('div', { style: S.statValue }, String(value ?? '—')),
      )
    }
    function Field({ label, children }) {
      return h('div', { style: S.field },
        h('label', { style: S.label }, label), children)
    }

    const LINE_KEYS = ['dsh-latest', 'full', 'alpha']

    function Section({ ctx }) {
      const t = ctx.locale.bind(NS)
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [search, setSearch] = useState('')
      const [busy, setBusy] = useState('')
      const [openLog, setOpenLog] = useState(null)
      const [logText, setLogText] = useState('')
      const pollRef = useRef(null)

      const refresh = useCallback(async () => {
        try {
          const d = await api('/status')
          setData(d); setError('')
        } catch (e) { setError(String(e?.message || e)) }
      }, [])

      useEffect(() => { void refresh() }, [])

      useEffect(() => {
        if (data?.task?.status === 'running' && !pollRef.current) {
          pollRef.current = setInterval(async () => {
            try {
              const { task } = await api('/task')
              setData(d => d ? { ...d, task } : d)
              if (task.status !== 'running') {
                clearInterval(pollRef.current); pollRef.current = null
                void refresh()
              }
            } catch {}
          }, 1500)
        }
      }, [data?.task?.status])
      useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current) }, [])

      const saveConfig = async (patch) => {
        setBusy('saving'); setNotice('')
        try {
          const r = await post('/config', patch)
          setData(d => d ? { ...d, config: r.config } : d)
          setNotice('✓ ' + t('saving'))
        } catch (e) { setError(String(e?.message || e)) }
        setBusy('')
      }

      const applyLine = async (line, version) => {
        setBusy(line); setNotice(''); setError('')
        const sinceMs = Date.now()
        try {
          await post('/select', { line, version })
          setNotice(t('waitReload'))
          await waitForAutoReload(sinceMs)
        } catch (e) { setError(String(e?.message || e)) }
        setBusy('')
      }

      // Manual re-check: run the read-only scan now and refresh the report.
      const runCheck = async () => {
        setBusy('refresh'); setNotice(''); setError('')
        try {
          await post('/check', {})
          for (let i = 0; i < 180; i++) {
            await new Promise(r => setTimeout(r, 1000))
            const { task } = await api('/task')
            if (task.status === 'running') continue
            if (task.status === 'failed') setError(task.error || t('failed'))
            break
          }
          await refresh()
        } catch (e) { setError(String(e?.message || e)) }
        finally { setBusy('') }
      }

      // After a restart is scheduled, watch task.json until the boot triggered
      // by THAT restart has fully finished, then reload the whole page. A data
      // refresh is not enough: a new DSH build or plugin only registers its
      // full feature set at page load. Timestamps avoid guessing a fixed wait:
      // boot may run twice (update -> restart -> confirm), so we wait for the
      // final one whose result says no further restart is coming.
      const waitForAutoReload = async (sinceMs) => {
        const deadline = sinceMs + 5 * 60 * 1000
        let stable = false
        while (Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 1500))
          const d = await probeTask()
          const task = d?.task
          if (!task || !task.at) continue
          // Only accept a boot record created after the restart was requested.
          if (Date.parse(task.at) <= sinceMs) continue
          // boot writes `result` only when it has finished (done/failed).
          // `restart-pending` and `running` have no result yet.
          if (!task.result) continue
          // changed=true means boot scheduled ANOTHER restart to load the new
          // build; keep waiting for the follow-up boot that confirms stability.
          if (task.result.changed === true) continue
          stable = true
          break
        }
        if (!stable) { setNotice(t('reloadTimeout')); return }
        setNotice(t('reloading'))
        await new Promise(r => setTimeout(r, 400))
        window.location.reload()
      }

      // Restart DSH; boot performs its normal update decision afterwards.
      const restartOnly = async () => {
        setBusy('restart'); setNotice(''); setError('')
        const sinceMs = Date.now()
        try {
          await post('/restart', {})
          setNotice(t('waitReload'))
          await waitForAutoReload(sinceMs)
        } catch (e) { setError(String(e?.message || e)) }
        setBusy('')
      }

      const viewLog = async (version) => {
        try {
          const r = await api('/logs/' + encodeURIComponent(version))
          setLogText(r.text || '(empty)'); setOpenLog(version)
        } catch (e) { setError(String(e?.message || e)) }
      }

      // Restore to any historical version. Uses the same transient version-switch
      // path as the search box: never changes the default line/strategy.
      const restore = (version) => applyLine('custom', version)

      if (error && !data) {
        return h('div', { style: S.wrap },
          h('div', { style: S.title }, t('title')),
          h('div', { style: S.err }, error),
          h('button', { style: S.btn, onClick: () => void refresh() }, '↻'))
      }
      if (!data) return h('div', { style: S.wrap }, h('div', { style: S.muted }, '…'))

      const cfg = data.config || {}
      const scan = data.scan || {}
      const lines = data.lines || {}
      const active = data.currentVersion
      const task = data.task || {}
      const taskBusy = task.status === 'running'
      const launchMode = data.restart?.launch?.mode || 'none'
      const launch = data.restart?.launch || {}
      const stateText = task.status === 'running' ? t('running')
        : task.status === 'done' ? t('done')
        : task.status === 'failed' ? t('failed') : t('idle')

      // Plugin-only updates keep the same DSH version; show them as their own
      // history kind, listing only the plugins that actually moved.
      const isPluginOnly = (e) => e?.type === 'plugins'
        || (e?.from && e?.from === e?.to && /^(ok|rolled-back|rollback-failed)$/.test(e?.result || ''))
      const fmtPluginChange = (s) => String(s)
        .replace(/\s*->\s*/g, ' → ')
        .replace(/^(\S+)\s+/, '$1：')
      const pluginChangesText = (e) => {
        if (Array.isArray(e.pluginChanges) && e.pluginChanges.length) {
          return e.pluginChanges.map(fmtPluginChange).join('；')
        }
        const entries = Object.entries(e.plugins || {})
        return entries.length ? entries.map(([p, v]) => `${p}：${v}`).join('；') : '—'
      }
      const dshChangesText = (e) => `${e.from || '—'} → ${e.to || '—'}`

      return h('div', { style: S.wrap },
        h('div', { style: S.title }, t('title')),
        h('div', { style: S.subtitle }, t('subtitle')),

        h('div', { style: S.grid },
          h(Stat, { label: t('currentVersion'), value: active }),
          h(Stat, { label: t('launchMode'), value: launch.label || t('launch.' + launchMode) }),
          h(Stat, {
            label: t('lastOp'),
            value: data.lastOperation?.pluginsChanged && !data.lastOperation?.dshChanged
              ? t('historyPlugins') : (data.lastOperation?.status || '—'),
          }),
        ),

        // Config: default line is shown via highlight below; update switches + logKeep here.
        // Detection itself is unconditional — it is the script's first job.
        // "Auto update" is a select-all; the two sub-switches are independent,
        // but the selected line's strategy still outranks them (see autoHint).
        h('label', { style: S.checkRow },
          h('input', {
            type: 'checkbox', checked: !!cfg.autoUpdate, disabled: taskBusy,
            ref: el => { if (el) el.indeterminate = !!(cfg.dshUpdate !== cfg.pluginUpdate) },
            onChange: e => void saveConfig({ autoUpdate: e.target.checked }),
          }),
          h('span', {}, t('autoUpdate')),
        ),
        h('div', { style: S.subChecks },
          h('label', { style: S.checkRow },
            h('input', {
              type: 'checkbox', checked: !!cfg.dshUpdate, disabled: taskBusy,
              onChange: e => void saveConfig({ dshUpdate: e.target.checked }),
            }),
            h('span', {}, t('dshUpdate')),
          ),
          h('label', { style: S.checkRow },
            h('input', {
              type: 'checkbox', checked: !!cfg.pluginUpdate, disabled: taskBusy,
              onChange: e => void saveConfig({ pluginUpdate: e.target.checked }),
            }),
            h('span', {}, t('pluginUpdate')),
          ),
        ),
        h('div', { style: { ...S.hint, paddingLeft: 22, marginTop: -2 } }, t('autoHint')),
        h(Field, { label: t('logKeep') },
          h('input', {
            type: 'number', min: 1, max: 20, step: 1, style: S.input,
            value: cfg.logKeep ?? 5,
            onChange: e => void saveConfig({ logKeep: Number(e.target.value) }),
          }),
        ),

        h('div', { style: S.divider }),
        h('div', { style: S.listTitle }, t('lines')),
        h('div', { style: S.lines },
          LINE_KEYS.map(key => {
            const ln = (scan.lines || {})[key] || lines[key] || {}
            const meta = lines[key] || {}
            const version = ln.version
            const isDefault = cfg.line === key
            const disabled = taskBusy || !version
            return h('div', {
              key,
              style: { ...S.lineCard, ...(isDefault ? S.lineCardActive : {}) },
            },
              h('div', { style: S.lineHead },
                h('strong', {}, t('line.' + key)),
                h('span', { style: S.badge }, meta.strategy || ln.strategy || ''),
              ),
              h('div', { style: S.lineDesc }, meta.desc || ln.desc || ''),
              h('div', { style: S.lineVer },
                (t('currentVersion') + ': ') + (version || t('notAvailable')),
              ),
              Object.keys(ln.pins || {}).length > 0 &&
                h('div', { style: S.lineSmall },
                  t('pluginCompat') + ': ' + Object.entries(ln.pins).map(([p, v]) => `${p}@${v}`).join(', ')),
              (ln.disabled || []).length > 0 &&
                h('div', { style: S.lineWarn },
                  t('noCompat') + ': ' + ln.disabled.join(', ')),
              h('button', {
                style: isDefault ? S.btn : S.btnPrimary,
                disabled: disabled,
                onClick: () => void applyLine(key),
              }, isDefault ? t('using') : t('useThis')),
            )
          }),
        ),

        h('div', { style: S.divider }),
        h('div', { style: S.listTitle }, t('searchTitle')),
        h('div', { style: S.row },
          h('input', {
            style: S.input, value: search, placeholder: t('searchPh'),
            onChange: e => setSearch(e.target.value),
          }),
          h('button', {
            style: S.btn, disabled: taskBusy || !/^\d/.test(search.trim()),
            onClick: () => void applyLine('custom', search.trim()),
          }, t('search')),
        ),

        h('div', { style: S.divider }),
        h('div', { style: S.actions },
          h('button', { style: S.btn, disabled: taskBusy || busy === 'refresh', onClick: () => void runCheck() },
            busy === 'refresh' ? t('checking') : t('refresh')),
          h('button', { style: S.btnWarn, disabled: taskBusy, onClick: () => void restartOnly() }, t('restart')),
        ),
        (notice || error) && h('div', { style: error ? S.err : S.notice }, error || notice),

        h('div', { style: S.divider }),
        h('div', { style: S.listTitle }, t('updateLogs')),
        h('div', { style: S.hint }, t('failureHint')),
        h('div', { style: S.list },
          (data.logs || []).length === 0
            ? h('div', { style: S.muted }, t('noLogs'))
            : data.logs.map(entry => h('div', { key: entry.version, style: S.row },
                h('span', { style: S.tag }, entry.version),
                /失败|fail|error/i.test(entry.result || '') ? h('span', { style: S.bad }, t('failed')) : null,
                h('button', { style: S.mini, onClick: () => void viewLog(entry.version) }, t('viewLog')),
              )),
        ),
        openLog && h('div', { style: S.taskBox },
          h('div', { style: S.taskHead },
            h('strong', {}, openLog),
            h('button', { style: S.mini, onClick: () => { setOpenLog(null); setLogText('') } }, '×'),
          ),
          h('pre', { style: S.log }, logText),
        ),

        h('div', { style: S.divider }),
        h('div', { style: S.listTitle }, t('history')),
        h('div', { style: S.hint }, t('historyHint')),
        h('div', { style: S.list },
          (data.history || []).length === 0
            ? h('div', { style: S.muted }, t('noHistory'))
            : data.history.map((e, i) => isPluginOnly(e)
              ? h('div', { key: i, style: S.histRow, title: e.to || '' },
                  h('span', { style: S.histLabel }, t('historyPlugins') + '：'),
                  h('span', { style: S.histDetail }, pluginChangesText(e)),
                  h('span', {
                    style: { ...(/fail/i.test(e.result || '') ? S.bad : S.ok), whiteSpace: 'nowrap' },
                  }, t('result_' + e.result) || e.result),
                  e.error ? h('span', { style: S.lineWarn }, String(e.error).slice(0, 80)) : null,
                )
              : h('div', { key: i, style: S.histRow },
                  h('span', { style: S.histTag }, t('historyDsh')),
                  h('span', { style: S.histDetail }, dshChangesText(e)),
                  h('span', {
                    style: { ...(/fail/i.test(e.result || '') ? S.bad : S.ok), whiteSpace: 'nowrap' },
                  }, t('result_' + e.result) || e.result),
                  e.error ? h('span', { style: S.lineWarn }, String(e.error).slice(0, 80)) : null,
                  (e.to && e.to !== active && /^\d/.test(e.to))
                    ? h('button', {
                        style: S.mini,
                        disabled: taskBusy,
                        onClick: () => void restore(e.to),
                      }, t('restore'))
                    : null,
                ),
            ),
        ),

        h('div', { style: S.taskBox },
          h('div', { style: S.taskHead },
            h('strong', {}, t('activity')),
            h('span', { style: task.status === 'failed' ? S.bad : S.ok }, stateText),
          ),
          (task.log || []).length > 0 && h('pre', { style: S.log }, (task.log || []).slice(-10).join('\n')),
        ),

        h('div', { style: S.hint }, t('restartHint')),
        launch.restartCommand && h('div', {
          style: { ...S.hint, fontFamily: 'monospace', opacity: 0.75, wordBreak: 'break-all' },
          title: t('restartCommandHint'),
        }, `${t('restartCommand')}: ${launch.restartCommand}`),
      )
    }

    const S = {
      wrap: { padding: '4px 2px 24px', fontSize: 13, lineHeight: 1.5 },
      title: { fontSize: 18, fontWeight: 700, marginBottom: 4 },
      subtitle: { fontSize: 12, opacity: .7, marginBottom: 18 },
      field: { marginBottom: 12 },
      label: { display: 'block', fontWeight: 600, marginBottom: 5, fontSize: 12 },
      input: { flex: 1, minWidth: 0, padding: '7px 9px', borderRadius: 6, border: '1px solid rgba(128,128,128,.4)', background: 'transparent', color: 'inherit', fontSize: 13 },
      checkRow: { display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0', cursor: 'pointer' },
      subChecks: { display: 'flex', flexWrap: 'wrap', gap: '0 22px', paddingLeft: 22, marginTop: -4 },
      divider: { height: 1, background: 'rgba(128,128,128,.25)', margin: '16px 0' },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 18 },
      stat: { padding: '8px 10px', borderRadius: 8, background: 'rgba(128,128,128,.09)' },
      statLabel: { fontSize: 11, opacity: .65 },
      statValue: { fontSize: 14, fontWeight: 600, marginTop: 2, wordBreak: 'break-all' },
      listTitle: { fontWeight: 600, marginBottom: 8 },
      lines: { display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 4 },
      lineCard: { padding: '10px 12px', borderRadius: 9, border: '1px solid rgba(128,128,128,.3)' },
      lineCardActive: { borderColor: '#3c6df0', background: 'rgba(60,109,240,.07)' },
      lineHead: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 },
      badge: { fontSize: 11, padding: '1px 7px', borderRadius: 10, background: 'rgba(128,128,128,.16)', opacity: .85 },
      lineDesc: { fontSize: 11, opacity: .7, marginBottom: 4 },
      lineVer: { fontSize: 13, fontFamily: 'monospace', marginBottom: 4 },
      lineSmall: { fontSize: 11, opacity: .75, wordBreak: 'break-all', marginBottom: 4 },
      lineWarn: { fontSize: 11, color: '#c04545', marginBottom: 6 },
      list: { display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 8 },
      row: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 },
      histRow: { display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap', padding: '6px 8px', borderRadius: 6, background: 'rgba(128,128,128,.06)' },
      histLabel: { flex: '0 0 auto', fontWeight: 600, whiteSpace: 'nowrap' },
      histTag: { flex: '0 0 auto', padding: '2px 7px', borderRadius: 5, background: 'rgba(128,128,128,.14)', fontFamily: 'monospace', fontSize: 12 },
      histDetail: { flex: '1 1 240px', minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word', lineHeight: 1.5 },
      tag: { flex: 1, padding: '4px 8px', borderRadius: 5, background: 'rgba(128,128,128,.1)', fontFamily: 'monospace', fontSize: 12 },
      actions: { display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
      btn: { padding: '7px 13px', borderRadius: 6, border: '1px solid rgba(128,128,128,.45)', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 13 },
      btnPrimary: { padding: '7px 13px', borderRadius: 6, border: 'none', background: '#3c6df0', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600 },
      btnWarn: { padding: '7px 13px', borderRadius: 6, border: '1px solid rgba(200,90,90,.6)', background: 'transparent', color: '#c04545', cursor: 'pointer', fontSize: 13 },
      mini: { padding: '3px 9px', borderRadius: 5, border: '1px solid rgba(128,128,128,.4)', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 11 },
      taskBox: { padding: 10, borderRadius: 8, background: 'rgba(128,128,128,.08)', marginBottom: 12 },
      taskHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
      log: { maxHeight: 180, overflow: 'auto', fontSize: 11, fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 },
      ok: { color: '#1c7a43' },
      bad: { color: '#c04545', fontSize: 11 },
      err: { color: '#c04545', fontSize: 12, margin: '8px 0' },
      notice: { color: '#2d4bb0', fontSize: 12, margin: '8px 0' },
      hint: { fontSize: 11, opacity: .6, margin: '8px 0', lineHeight: 1.5 },
      muted: { opacity: .6, padding: 12 },
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }), 'version-manager: dictionaries')
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'version-manager',
        order: 40,
        label: () => t('nav'),
        locale: NS,
      }, props => h(Section, { ...props, ctx })))
    }

    return { apply, inject }
  },
})
