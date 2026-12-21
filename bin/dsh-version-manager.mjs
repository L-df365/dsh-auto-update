#!/usr/bin/env node
// dsh-version-manager CLI. Loaded at DSH boot (`boot`) and runnable on demand.
// Two-way param passing: `scan` prints the compatibility report (script->page);
// `select`/boot apply a chosen line (page->script). Not a systemd service.

import fsp from 'node:fs/promises'

// Set DRY before importing any lib (util snapshots it at load time).
const argv = process.argv.slice(2)
const cmd = argv[0] || 'check'
globalThis.__DSM_DRY__ = argv.includes('--dry-run')

const { VM_HOME } = await import('../lib/config.mjs')
await fsp.mkdir(VM_HOME, { recursive: true })

async function main() {
  switch (cmd) {
    case 'scan':
    case 'check': {
      const { check } = await import('../lib/core.mjs')
      await check()
      break
    }
    case 'boot':
    case 'auto': {
      const { runBoot } = await import('../lib/boot.mjs')
      process.stdout.write(`boot: ${JSON.stringify(await runBoot())}\n`)
      break
    }
    case 'select': {
      // page/shell -> script: persist line + restart (swap happens at boot).
      const line = argv[1]
      const version = argv[2] && argv[2] !== '--dry-run' ? argv[2] : undefined
      const { setConfig } = await import('../lib/config-state.mjs')
      const { readJson, writeJson } = await import('../lib/util.mjs')
      const { PENDING_FILE } = await import('../lib/config.mjs')
      const { scheduleRestart } = await import('../lib/restart.mjs')
      const cfg = await setConfig({ line })
      await writeJson(PENDING_FILE, { line, version: version || null, requestedAt: new Date().toISOString() })
      const info = await scheduleRestart(1500)
      process.stdout.write(`selected ${line}, restart=${info?.mode}, config=${JSON.stringify(cfg)}\n`)
      break
    }
    case 'line': {
      const { getConfig, setLine } = await import('../lib/config-state.mjs')
      if (argv[1]) process.stdout.write(`默认版本线: ${JSON.stringify(await setLine(argv[1]))}\n`)
      else process.stdout.write(`${JSON.stringify(await getConfig(), null, 2)}\n`)
      break
    }
    case 'apply': {
      const { applyLine } = await import('../lib/core.mjs')
      const r = await applyLine(argv[1])
      process.stdout.write(`applied: ${JSON.stringify(r)}\n`)
      break
    }
    case 'status': {
      const { status } = await import('../lib/core.mjs')
      await status()
      break
    }
    case 'versions': {
      const { versions } = await import('../lib/core.mjs')
      await versions()
      break
    }
    case 'rollback': {
      const { rollback } = await import('../lib/core.mjs')
      await rollback(argv[1])
      break
    }
    case 'switch': {
      const { switchVersion } = await import('../lib/core.mjs')
      await switchVersion(argv[1])
      break
    }
    case 'backup': {
      const { getBackup } = await import('../lib/backup.mjs')
      process.stdout.write(JSON.stringify(await getBackup(), null, 2) + '\n')
      break
    }
    case 'logs': {
      const { listLogs, readLog, pruneLogs } = await import('../lib/logs.mjs')
      if (argv[1] === 'prune') {
        process.stdout.write(`deleted: ${JSON.stringify(await pruneLogs())}\n`)
      } else if (argv[1]) {
        process.stdout.write(await readLog(argv[1]))
      } else {
        process.stdout.write(JSON.stringify(await listLogs(), null, 2) + '\n')
      }
      break
    }
    case 'autoupdate':
    case 'autocheck': {   // legacy alias — select-all (sets both switches)
      const { getConfig, setAutoUpdate } = await import('../lib/config-state.mjs')
      const v = argv[1]
      if (v === 'on') await setAutoUpdate(true)
      else if (v === 'off') await setAutoUpdate(false)
      else process.stdout.write(`autoupdate: ${(await getConfig()).autoUpdate ? 'on' : 'off'}\n`)
      break
    }
    case 'dshupdate': {
      const { getConfig, setDshUpdate } = await import('../lib/config-state.mjs')
      const v = argv[1]
      if (v === 'on') await setDshUpdate(true)
      else if (v === 'off') await setDshUpdate(false)
      else process.stdout.write(`dshUpdate: ${(await getConfig()).dshUpdate ? 'on' : 'off'}\n`)
      break
    }
    case 'pluginupdate': {
      const { getConfig, setPluginUpdate } = await import('../lib/config-state.mjs')
      const v = argv[1]
      if (v === 'on') await setPluginUpdate(true)
      else if (v === 'off') await setPluginUpdate(false)
      else process.stdout.write(`pluginUpdate: ${(await getConfig()).pluginUpdate ? 'on' : 'off'}\n`)
      break
    }
    case 'probe': {
      const { probeRestart } = await import('../lib/restart.mjs')
      process.stdout.write(JSON.stringify(await probeRestart(), null, 2) + '\n')
      break
    }
    case 'restart': {
      const { restartNow } = await import('../lib/restart.mjs')
      process.stdout.write(`restart: ${JSON.stringify(await restartNow())}\n`)
      break
    }
    case 'help':
    case '-h':
    case '--help':
      showHelp()
      break
    default:
      process.stdout.write(`未知命令: ${cmd}\n\n`)
      showHelp()
      process.exitCode = 1
  }
}

function showHelp() {
  process.stdout.write(`DSH 版本管理 —— 像普通软件一样的"检查更新"，附版本兼容管理与回退

用法: dsh-version-manager <命令> [选项]

命令:
  scan|check        检测并输出 3 条版本线 + 插件兼容性（只读；脚本->设置页的传参）
  select <线> [版本] 选择版本线、写意图并触发重启（页面->脚本的传参；替换在 boot 执行）
  boot              启动阶段执行器：读取意图、执行版本替换、收集日志（仅 DSH 启动时内部调用）
  line [线]         查看/设置默认版本线: dsh-latest|full|alpha
  apply <线>        直接执行某条线（调试用，真实替换）
  status            查看状态（当前版本、默认线、备份、检测结果）
  versions          列出 npm 上的 DSH 版本（任意版本可切换）
  rollback [版本]    回退到上一版本或指定版本
  switch <版本>      切换到任意版本
  backup            查看当前/上一版本的轻量备份（版本号+插件清单，无大文件）
  logs [版本|prune] 查看更新日志 / 按版本清理（保留最新 N 个版本）
  autoupdate [on|off] 全选：同时开关 DSH 更新与插件更新（默认开）
                      autocheck 是它的旧别名
  dshupdate [on|off] 仅 DSH 更新：DSH 目标版本变化时更新（连带插件），不追平独立插件
  pluginupdate [on|off] 仅插件更新：DSH 不动，只把插件更新到当前版本兼容的版本
  probe             探测 DSH 启动方式与重启方式（只读）
  restart           按探测到的启动方式重启 DSH

版本线（策略已绑定到线，不再是独立下拉）:
  dsh-latest   最新 DSH（DSH 优先；插件跟不上就关掉，保证 DSH 活着）
  full         功能最全（所有插件都有兼容版本的最新 DSH）
  alpha        最新预览（alpha）

自动更新三开关（可在设置页勾选）:
  全选          = DSH 更新 + 插件更新，原策略（默认）
  DSH 更新      = 仅当 DSH 目标版本变化时更新，连带插件；不追平独立插件漂移
  插件更新      = DSH 永不更新，只把插件更新到当前已装 DSH 兼容的版本
  都关闭        = 只检测不更新（保持当前版本）

保持当前版本 = 关闭全部自动更新（autoupdate off），不再是单独的版本线。
回退到旧版本 = 升级历史里点「恢复此版本」或 rollback <版本>，不再是 backup 线。

设计:
  设置页只传参 + 触发重启；真正的替换只在 DSH 启动的 boot 阶段执行，
  所以运行中的脚本不会被自己的更新打断。重启是唯一触发条件。
  不复制 1.4G 大包、不做快照、不做热更新——重启即"热更新"。
  版本切换 = npm install -g + 还原插件清单 + 重启；备份只存版本号和清单。
  兼容性 = peer 声明只做静态预筛，真正判断靠 verify() 实际加载；加载失败
  即走原有回退机制（DSH + 插件还原到更新前），保活且不自动重启。

选项:
  --dry-run  仅演示，不实际修改
`)
}

main().catch((e) => {
  process.stderr.write(`dsh-version-manager: ${e?.stack || e}\n`)
  process.exitCode = 1
})
