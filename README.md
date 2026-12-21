# DSH 自动更新（dsh-auto-update）

给 DSH 装上普通软件式的**自动更新**：每次启动自动检测，有新版就更新 DSH 和三方插件，实测不兼容就回退保活。版本线选择、回退、历史都是配套的辅助能力，核心只有一件事——**让 DSH 始终更新到能正常运行的版本，不死机**。

它不是常驻服务，而是随 DSH 启动执行一次的插件 + 一个可在设置页操作的脚本。

> 包名、CLI 命令名、API 前缀（`/api/dsh-auto-update`）、状态目录（`~/.dsh/auto-update/`）、cordis id 统一为 `dsh-auto-update`。早期版本的状态目录若仍存在，会在首次启动时自动迁移到新目录，历史不丢。

## 核心原则（怎么理解这个插件）

1. **不做热更新**。DSH 不支持热更新；换版本 = 换全局 npm 包 + 重启，重启后重连即可。
2. **不复制 1.4G、不做快照、不做软链版本仓库**。DSH 的 1.4G 里 99% 是固定的第三方二进制，真正随版本变的只有一百多 KB。版本切换交给 `npm install -g`，回退交给 npm 缓存。我们只存版本号和插件清单（几 KB 的 JSON）。
3. **脚本与设置页分离，双向传参**：
   - 脚本 `scan` 检测兼容性、产出 3 条推荐版本线 → 设置页读取展示（脚本 → 页面）；
   - 设置页选一条线 → 只写意图 + 触发重启（页面 → 脚本）；
   - **真正的版本替换只在重启后的 boot 阶段执行**，运行中的脚本不会被自己的更新打断。重启是唯一触发条件。
   - **重启完成后设置页自动整页刷新**：点「重启」或选线后，页面按 `task.json` 的 boot 结果轮询——等这次重启触发的 boot 真正结束且不再需要重启（有变更时会再重启一次加载新版本，会继续等），才 `location.reload()`。这样新 DSH/新插件在页面加载时完整注册，不用手动刷新。更新时间不固定也不受影响；5 分钟超时则提示手动刷新。
4. **每次启动先检测、可选自动更新**：`scan()` 在每次启动无条件先跑——探测本机版本、最新 DSH、各版本线目标版本，再比对。这是脚本的第 1 项工作，**不是一个开关**。检测完要不要更新，由三个开关决定（见下节）。
5. **三个自动更新开关**：设置页「自动更新（全选）」是下面两项的总开关，默认全选。**版本线的策略始终高于开关**——开关只决定允许哪些触发，不能推翻当前线对更新顺序/前置条件的要求。
   - **全选**（DSH 更新 + 插件更新）= 原策略：DSH 目标版本不同就换 DSH 并连带更新插件；即使 DSH 已是最新，只要插件落后于当前版本线的兼容 pin，也会独立更新插件（已一致则静默跳过，不会循环）。
   - **仅 DSH 更新**：只在 DSH 目标版本变化时更新——换 DSH 时连带把插件更新到新版本兼容的版本；DSH 没新版时**不做**独立插件追平（降低插件更新频率）。
     - `full`（功能最全 / 插件优先）例外：插件必须先对齐到目标版本的兼容 pin 才能换 DSH。因此「仅 DSH 更新」在这条线上**不能直接跳到 DSH**，会先把插件对齐，再升级 DSH；即使关了「插件更新」，策略仍优先于开关（对齐属于这次 DSH 更新的一部分，不是独立的插件追平）。
     - `dsh-latest` / `alpha`（DSH 优先）：「仅 DSH 更新」可忽略插件对齐要求，直接升到该线的最新 DSH，插件随后按兼容版本追平（跑不起来就由 DSH 跳过/禁用）。
   - **仅插件更新**：DSH 版本永不变化，只把插件更新到「当前已装 DSH 版本」兼容的版本。
   - 都关闭 = 只检测不更新（保持当前版本，上方始终显示当前版本号）。
6. **插件更新与 DSH 更新的顺序由版本线决定**：`full`（插件优先）先把三方插件对齐到目标 pin，再换 DSH；`dsh-latest` / `alpha`（DSH 优先）先换 DSH，再更新插件。两步独立动作，但顺序服从当前线的策略。
7. **版本号声明只是静态预筛，真正兼容靠实际加载测试**：静态预筛看的是插件 `peerDependencies` 里与 DSH 同 scope、且以 `dsh-` 开头的包（scope 从 `@deepseek-ai/dsh` 包名推导，**不写死 `dsh-llm`/`dsh-commands`**），插件新增或改名 bundle 的 peer 都能自动识别；`cordis` 等独立框架不在其中。`verify()` 会真的加载新组合，只要 DSH 起不来就判定为不兼容。三条线（`full` / `dsh-latest` / `alpha`）和「仅插件更新」都做这个测试；测试失败就走原有的回退机制——把 DSH 和插件还原到更新前的状态，DSH 保活，且不会自动重启（不会死循环）。DSH 自带的 skip 不重复处理：插件声明的 peer 不匹配时 DSH 自己跳过。
8. **实测不兼容的插件版本打标签，下次跳过**：实测加载测试判定某个插件版本让 DSH 起不来时，把这个「插件名 + 版本号」记入 `incompatible.json`（打一次标签即可）。之后每次检测选版本都会跳过这些已标记的版本，改挑下一个声明兼容的版本，**同一个坏版本不会重复测试**。标签按插件版本记，不绑定 DSH 版本；这是唯一的「不兼容记忆」，不记录逐个插件回退过程。
9. **三方插件动态识别，不写死名单**：每次检测从 profile 的 `dependencies` 自动读取插件，排除官方 `@deepseek-ai/*` bundle 和管理器自己。用户之后安装任意新插件，下次检测自动纳入版本管理，无需改代码；回退快照同样覆盖这些插件。profile 名也取自 `DSH_PROFILE` 环境变量（默认 `web`），不是写死的。

## 3 条版本线（策略已绑定到线，不再是独立下拉）

| 线 | 策略 | 含义 |
|---|---|---|
| `dsh-latest` | DSH 优先 | 直接升到最新 DSH，不要求插件先对齐；插件跟不上或跑不起来就关掉，保证 DSH 活着 |
| `full`（默认） | 插件优先 / 功能最全 | 先把插件对齐到兼容 pin，再升到「所有插件都有兼容版本」的最新 DSH，功能最全 |
| `alpha` | 预览版 | 直接升到最新 alpha，不要求插件先对齐（不一定稳定） |

当前装的版本必定是这三条之一（或它们之间的某个历史版本）；要「保持当前版本」直接关掉自动更新即可，页面上方始终显示当前版本号，不再单列一条。回退到旧版本用「升级历史 → 恢复此版本」，和搜索框一样按具体版本号切，不再是「上一版本」线。

另外设置页有搜索框，可切到任意已发布的 DSH 版本。

## 状态文件都在哪

统一在 `~/.dsh/auto-update/`：

| 文件 | 内容 |
|---|---|
| `config.json` | 默认版本线、DSH更新/插件更新两个开关（autoUpdate 为全选派生值）、日志保留数 |
| `backup.json` | 当前版本 + 上一版本的「版本快照」（DSH 版本号 + 插件版本 + 已启用 bundle 列表） |
| `scan.json` | 最近一次 `scan` 的兼容性报告（3 条线的目标版本与插件版本） |
| `state.json` | 上次操作结果（ok / rolled-back / failed …） |
| `pending.json` | 设置页写入的待执行意图（选线/切换），boot 执行前会清空 |
| `update-logs/<版本>.log` | **按 DSH 版本命名**的更新日志，记录每次更新成功/失败原因 |
| `history.jsonl` | **升级历史**（append-only）：每次版本变更一行，含时间/from/to/版本线/结果/失败原因；最多留 50 条 |
| `incompatible.json` | 实测加载失败的插件版本标签（跳过这些版本，避免重复测试） |
| `auto-update.log` | 插件自身的轻量运行轨迹 |

## 回退怎么做（重要）

「备份」**不是**一份 1.4G 的拷贝，而是 `backup.json` 里的一组版本号和插件清单。回退时：

1. `npm install -g @deepseek-ai/dsh@<上一版本号>`（走 npm 缓存，通常几秒到几十秒）；
2. 按 `backup.json` 里的清单还原三方插件版本与 bundle 启用列表（pnpm + `cordis.patch.yml`）；
3. 重启 DSH 加载旧版本。

触发方式：设置页「升级历史」里点某条的「恢复此版本」，或命令行 `dsh-auto-update rollback [版本]`（按具体版本号回退，和历史恢复同一路径）。更新失败时脚本会自动回退到更新前的版本。不再提供「上一版本」版本线——它和历史恢复重复。

手动查看/回退：

```bash
VM=~/.dsh/auto-update
cat $VM/backup.json                 # 看当前/上一版本
dsh-auto-update backup          # 同上（格式化）
dsh-auto-update rollback        # 回到上一版本
dsh-auto-update rollback 0.2.3-alpha.2   # 回到指定版本
```

## 更新日志与失败提示

- 日志**由 boot/更新脚本在重启时收集写入**（`update-logs/<版本>.log`），插件本身不生成日志内容。
- 设置页插件只做两件事：**读取**日志展示失败提示、**按版本清理**（保留最新 N 个版本的日志，N 默认 5，可设置）。清理按「版本」而不是「次数」——同一版本多次尝试共用一份日志。
- 失败后：设置页「更新日志」区会列出各版本日志并标注失败，点「查看」展开原因。

```bash
dsh-auto-update logs            # 列出各版本日志
dsh-auto-update logs <版本>     # 看某个版本的日志
dsh-auto-update logs prune      # 手动按版本清理，只留最新 N 份
```

## 升级历史

`history.jsonl` 是 append-only 的结构化流水：每次**真实的变更**由脚本追加一行，记录时间、从哪个版本到哪个版本、走的版本线、结果（ok / failed / rolled-back / rollback-failed / up-to-date / switched）和失败原因；最多保留最近 50 条（写入时自动裁剪）。DSH 版本没变、只更新了三方插件的记录带 `type: "plugins"` 和 `pluginChanges`，设置页显示为「插件更新」，不会被误读成 DSH 原地更新。

- **谁写**：只有 boot / 更新脚本在版本变更时写；设置页插件**只读不生成**。
- **设置页**：「升级历史」区列出各条记录（新→旧），失败的标红，任何历史版本都可点「恢复此版本」一键回退——恢复和「上一版本」一样属于一次性切换，**不改默认版本线**。
- 它和「更新日志」的区别：日志是给人看的文本、按 DSH 版本存；历史是结构化的每次操作记录，用来追溯和一键恢复。

## 启动方式探测与重启（跨平台，不硬编码）

探测层 `lib/supervisor.mjs` 是**证据驱动 + 可插拔**的，不假定任何平台一定是 systemd：

- 每个监督方式是一个 adapter，自己给出「我在这里」的证据和「怎么重启」的命令：
  `systemd-user` / `launchd`(macOS) / `pm2` / `windows-service` / `windows-task` / `direct`；
- 自动探测按平台收敛候选，取证据最强的那个；`probe` 命令和设置页会显示
  探测到的 provider、置信度、证据和**实际将执行的重启命令**，便于核对；
- **直接启动**的兜底不依赖 `/proc`：在 DSH 进程内就记录自己的
  cmdline/cwd/env（`launch-info.json`），重启时原样 detached 重拉；跨 PID
  namespace 的 shell 也能工作；
- 延迟重启由一个跨平台的 Node runner（`bin/restart-runner.mjs`）执行，
  不再拼 `sh -c 'sleep ...'` 字符串，Windows 路径带空格也没问题。

**任何未知平台/自定义启动方式都能覆盖，无需改代码**。两种等价写法：

```jsonc
// ~/.dsh/auto-update/restart.json
{
  "restart": ["supervisorctl", "restart", "dsh-web"],  // 任意命令（argv 数组）
  "restartThen": ["supervisorctl", "start", "dsh-web"],// 可选：第二步
  "port": 3080,
  "unit": "dsh-web.service"
}
```

```bash
# 或用环境变量（CI / 临时覆盖）
DSH_RESTART_CMD="supervisorctl restart dsh-web" dsh-auto-update probe
DSH_SUPERVISOR=pm2 dsh-auto-update probe        # 只跑指定 adapter
```

`restart.json` / 环境变量优先级最高，跳过一切猜测；设置页会显示「自定义重启命令」。

同理，Node/npm/DSH 的路径也从运行中的 `process.execPath` 与 nvm 布局推断
（可用 `DSH_VM_NODE_ROOT` 覆盖），不再写死任何具体机器的 nvm 路径，换机器或
换 Node 版本无需改代码。

## 常用命令

```bash
dsh-auto-update scan        # 检测并输出 3 条线 + 插件兼容性（只读）
dsh-auto-update status      # 当前状态
dsh-auto-update line        # 查看默认版本线；line full 设置
dsh-auto-update select full # 选线并重启（页面点按钮等价于此）
dsh-auto-update apply full  # 直接执行某条线（调试用）
dsh-auto-update probe       # 探测启动/重启方式
dsh-auto-update restart     # 按探测结果重启
dsh-auto-update autoupdate off   # 全选关：同时关掉 DSH 更新与插件更新
dsh-auto-update dshupdate off    # 只关 DSH 更新（保留插件独立更新）
dsh-auto-update pluginupdate off # 只关插件更新（保留 DSH 更新）
```

所有命令支持 `--dry-run`（只演示，不真的安装/重启/写状态）。

## 安装

在 DSH profile 目录里直接安装：

```bash
pnpm add --save-exact @l-df365/dsh-auto-update
```

也可从源码安装（尚未发布到 npm 或需要改代码时）：

```bash
git clone https://github.com/L-df365/dsh-auto-update.git
cd dsh-auto-update
pnpm add --save-exact file:$PWD
```

安装后重启 DSH 即可：插件在每次启动时自动检测，设置页中会出现「自动更新」分区。本插件当前版本 **2.1.0**。

> npm 包名为 `@l-df365/dsh-auto-update`（无 scope 的 `dsh-auto-update` 与已有包 `dsh-autoupdate` 过于相似，被 npm 拒绝注册）。CLI 命令仍是 `dsh-auto-update`，内部标识、API 路径、状态目录都不带 scope，安装方式之外的东西不受影响。

## 环境注意

- 需要能运行 DSH 的 Node 版本（dsh@0.3.x 要求 node `>=26.13.1`）。脚本从当前 `process.execPath` 和 nvm 布局自动推断 Node/npm 前缀，可用 `DSH_VM_NODE_ROOT` 覆盖，**不写死任何机器路径**；换机器或换 Node 版本无需改代码。
- 网络慢时可自行在 `~/.npmrc` 配镜像（例如 `registry.npmmirror.com`）；脚本不强制特定镜像，也不依赖任何加速器。
