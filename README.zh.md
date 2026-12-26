# dsh-schedule-no-agent

[English](README.md) | [中文说明](README.zh.md)

给 DeepSeek Harness（DSH）加一种**不调用模型**的定时任务：到点直接跑脚本，stdout 非空就记下来，为空就静默。

> **免责与商标声明**
> 本项目为独立的非官方社区插件，与 DeepSeek 无隶属、背书或赞助关系。相关产品名称与商标归各自权利人所有。本仓库自带图标（`icon.svg` 及内联 SVG）均为原创作品，按 [MITNC-1.0（MIT + NO CLAUDE）](LICENSE) 协议发布。

本包是**增量**插件：自己的存储、自己的定时器、自己的工具、自己的面板。
内置的「自动化任务」（schedule 服务 / schedule_* 工具 / 任务页面）一行都不改、不禁用、不接管。

## 现在有什么（v0.7.0 · DSH 0.3.0-rc.1）

| 部分 | 状态 |
| --- | --- |
| 宿主服务（独立任务表 jobs-v2.json、独立定时器、零 LLM 执行） | 完成 |
| 五个模型工具 script_job_create / list / update / run / delete | 完成 |
| 面板（左侧栏 `> _`「脚本任务」图标 → 独立页面） | 完成 |
| 面板的 HTTP 接口 /api/script-jobs* | 完成 |
| 面板内编辑任务、运行耗时、运行中已用时、侧栏状态点、相对时间 | 完成 |
| 会话归属标记 + 右侧运行记录浮层（手风琴） | 完成 |
| 错过的运行如实记账（跳过 N 次，不补跑） | 完成 |
| CLI scripts/job.mjs（增删查跑，agent 不可用时的备用入口） | 完成 |

## 三条不变量（为什么它不会再弄坏会话）

1. **零依赖**：package.json 没有 dependencies / peerDependencies，仓库里没有 node_modules。
   它连一个宿主包都不导入：交给 ctx.tools 的工具描述本来就是注册表形状（JSON-Schema 参数 + output 描述符），不需要 defineTool。
   这杜绝了「vendor 出第二份 dsh-session / dsh-llm」导致会话打不开那次事故。
2. **只插一行**：cordis.patch.yml 只有一条 insert，没有 disabled: true。内置 schedule 的 service、
   工具、存储域、面板、agent 预设全都不动。
3. **工具自己注册**：不往任何 agent 预设里加行，用 ctx.tools.register 在挂载 scope 上注册一次，
   该 scope 下的 agent 都能看到（0.3.0 起 agent 归属由 `ctx.agents` 注册表管，插件不再逐个 agent 注册）。

## 错过的运行（0.6.0）

到点的时候 DSH 没开、或者电脑关着，那次运行**不会补跑，但一定留痕**。三种情形：

| 情形 | 行为 |
| --- | --- |
| DSH 没开 / 电脑关着 | 跳过。下次启动时在运行记录里补一条「跳过 N 次」，并写明错过的时间段 |
| 启动正好落在同一分钟（±60 秒） | 立刻补跑那一次（迟跑），按正常运行记账 |
| 电脑睡眠、但 DSH 进程还活着 | 唤醒后补跑一次；错过多次也只跑一次，记录里是唤醒时刻 |

**为什么不补跑**：脚本可能有副作用（发通知、写库、调接口），开机瞬间连跑一堆比漏一次更糟。
默认只做「如实记账」，让人看得见：

- 卡片多一颗黄色药丸：`错过 2 次 · 11-17 17:25 起`（hover 有完整说明）
- 运行记录里多一行 `跳过 2 次`，点开是「DSH 当时没在运行，这些时间点没有执行」+ 具体时刻
- 顶部汇总多一颗 `1 个错过运行`
- output/<id>.log 里多一行 `skipped · host down · 2 missed (…)`
- CLI `node scripts/job.mjs list` 每个任务多一行 `missed: N run(s) skipped …`

**判定依据**：`jobs-v2.json` 里存着的 `nextAt` 就是「上次离开时还欠着的那一次」。启动时把它和现在比，
中间所有到点的时刻都算跳过；随后 `nextAt` 刷新并写回，所以同一次错过只记一笔，重启几次也还是一笔。
暂停中的任务不记账（本来就是你不想让它跑）。两个防误报的细节：**崩溃在「跑完了、还没来得及写回 nextAt」之间**的那一次不算错过
（靠运行记录里的开始时间判断）；**手动跑的**也不计入。这个记账不占「最近 20 次运行」以外的空间，也不会伪装成一次运行
（`exitCode` 是 null，不算失败、不算成功）。

## 面板

左侧栏多一个终端提示符图标（`> _`）「脚本任务」，点开是一个独立页面，与内置「自动化任务」页面并列：

- **顶部汇总**：共几个任务、几个上次失败、几个运行中、几个错过运行、下次多久之后（如「下次 3 小时后（17:25）」）。
- **卡片结构**（从上到下）：
  1. 标题行：标题 + 状态徽标（新运行 / 已暂停 / 运行中 / 上次失败）在左，右侧「下次 2026-11-18 17:25 · 3 小时后」
  2. 事实药丸：排期 / 解释器 / 超时 /「上次 成功 · 8 分钟前 · 22 秒 · 手动」（这颗按结果染色）；
     有过错过时末尾再多一颗黄色「错过 2 次 · 11-17 17:25 起」
  3. 脚本名（目录灰字跟在后面，完整路径在 hover 提示里），右端可带「来自会话 xxxxxxxx」
  4. 「最近输出」引用块（最多两行，超出省略；点它直接打开运行记录浮层）
  5. 按钮行：立即执行 / 暂停 / 编辑 / 删除，右侧复制输出 / 运行记录

  排期用**人话**：`25 7-17/10 * * *` → 「每天 07:25、17:25」，`30 8 * * 1-5` → 「工作日 08:30」，`*/15 * * * *` → 「每 15 分钟」，
  `0 9 1 * *` → 「每月 1 日 09:00」；描述不了的自定义表达式回退显示原文，原文始终在 hover 提示里。
- **按钮**：立即执行（后台跑，不阻塞页面；运行中显示已用秒数）、暂停/启用、**编辑**、删除（点一次变「确认删除」，4 秒不点自动还原）、
  复制输出（最近一次的 stdout/stderr 贴到剪贴板）、运行记录（打开右侧浮层查看）。
- **编辑**：卡片内展开表单，可改标题、脚本路径、解释器、超时（1–3600 秒）、频率（Cron / 每天 HH:MM / 每 N 秒），
  保存后立即重排下次运行；服务端校验失败会把原因显示在表单里。
- **运行记录**：每个任务保留 **20 次**（`runs.json` 同样保留 20 次）。卡片上只有一个「运行记录 N」按钮，
  **点开后整块历史在右侧浮层里**（贴顶贴底、宽 560px）：每次运行一行（时间 / 退出码 / 耗时 / 手动），
  错过的那次显示为「跳过 N 次」（时间列是被错过的那个时刻），
  **点这一行就地展开**那次的 stdout/stderr（手风琴，同一时间展开一条，再点收起）；浮层整体滚动，
  带「复制输出」「关闭」，Esc 也能关。卡片里**不展开任何记录**，页面高度完全不变。
- **会话归属（只是标记）**：用工具创建任务时自动记录调用方会话 id（`exec.agent.session.id`），卡片右端显示「来自会话 a1b2c3d4」，点一下在当前窗口打开那个会话；
  编辑表单里的「会话」一行可以手动填或清空（给已有的老任务补归属用）。**它不会把输出投递进会话、也不触发模型**——输出仍然只进 `runs.json` / `output/<id>.log` / 面板。
  CLI 建的、或从没有 agent 上下文的调用建的任务，这个字段为空（卡片上不显示）。
- **侧栏状态点**（优先级从高到低）：
  - **运行中 → 蓝色小点 + 呼吸动画**（有任务正在执行）
  - **上次失败 → 红色小点**
  - **有没看过的新运行 → 黄点**

  点开面板即视为侧栏「已看过」（记在 localStorage 的 dsh.script-jobs.seenRuns.v1）；没开面板时每 8 秒轮询一次状态。
  面板里不会因此变哑：**哪条任务更新了，卡片上会带一颗「新运行」徽标 + 黄色左边框**，
  看过这条任务的运行记录（或刷新页面）后它才消失——侧栏那点黄只告诉你「有东西」，卡片告诉你「是哪个」。
- **自动刷新**：每 4 秒拉一次 /api/script-jobs；有任务在跑时每秒重绘一次以更新已用秒数。

样式：以 .sjc- 为前缀的单一样式表 **src/panel.css**（卡片状态色边、hover、输入框 focus 环、按钮三态、1040px 居中栏）。
次级文字一律用 `color: inherit` + 透明度（而不是写死中灰），深色浅色主题都够对比度。

**改完怎么生效**：

| 改了什么 | 生效方式 |
| --- | --- |
| `src/panel.css`（颜色/间距/布局） | 构建 + **刷新页面**（面板挂载时会去 `/api/script-jobs/panel.css` 取最新样式） |
| `src/client.mjs`（结构/交互） | 构建 + **刷新页面**（客户端 bundle 按文件 revision 重新取） |
| `src/index.mjs` / `src/scheduler.mjs`（宿主：路由、工具、存储、定时器） | 构建 + **完全退出 DSH 再启动**（关闭窗口不够） |

版本号只用于面板自检：宿主每次启动读一次 `package.json`，客户端把自己的版本一起显示，不一致时顶部弹红条提醒「你还没真正重启」。

面板**不引入任何远端框架**：客户端半边就是一个 `window.__ModuleLoader__.load({id, factory})` 包，
只 `require("react")` 与 `@deepseek-ai/dsh-client-ui-primitives/client`（均为 Web 壳提供的静态模块），用普通同源 `fetch` 读自己的接口。

### 面板接口

六条宿主连接层的**精确 Fetch 路由**（ctx.connection.fetch.register），挂在 /api 认证栅栏内，只有 owner peer 能访问：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | /api/script-jobs | 全部任务 + 最近 20 条记录（运行与跳过）+ 正在跑的 id 与起始时间 + 宿主版本 |
| GET | /api/script-jobs/panel.css | 当前样式表（现读 src/panel.css，样式热更新靠它） |
| POST | /api/script-jobs/run | {id}，后台启动一次执行，立即返回 |
| POST | /api/script-jobs/toggle | {id, enabled} |
| POST | /api/script-jobs/update | {id, title?, scriptPath?, interpreter?, timeoutSeconds?, schedule?, enabled?, sessionId?}，只改传入的字段 |
| POST | /api/script-jobs/delete | {id} |

在没有 connection 服务的组合里（纯 CLI），这些路由不会注册，只剩五个工具和 CLI。

## 五个工具

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| script_job_create | title + script 或 script_path，interpreter，timeout_seconds，二选一的 cron / daily / every_seconds | 内联脚本写到 ~/.dsh/scripts/<id>.py 或 .sh |
| script_job_list | 无 | 任务、排期、启用状态、下次运行、最后一次运行摘要、错过的运行（missed） |
| script_job_update | id + 任意 title / script_path / interpreter / timeout_seconds / cron / daily / every_seconds / enabled / session_id | 只改传入的字段，重新校验排期并重排下次运行；session_id 空串=清除归属 |
| script_job_run | id | 立刻跑一次，不改动排期 |
| script_job_delete | id | 删任务，保留运行历史 |

cron 是标准五段式（分 时 日 月 周，支持 * , - /）；daily 是本地时间 HH:MM；every_seconds 最少 60。

## 数据文件与环境变量

默认目录为 `~/.dsh/schedule-no-agent/`（任务/记录/日志）和 `~/.dsh/scripts/`（脚本目录）：

| 文件 | 内容 |
| --- | --- |
| jobs-v2.json | { version: 2, jobs: [...] }，任务本体（含 nextAt、enabled、可选的 sessionId 归属） |
| runs.json | { version: 1, runs: { "<id>": [最近 20 条] } }；运行形如 { at, startedAt, durationMs, exitCode, timedOut, manual, stdout, stderr }，老记录没有 durationMs 也能读；错过是另一种记录 { at, skipped: true, missed, missedFrom, missedTo, exitCode: null } |
| output/<id>.log | 该任务的滚动输出日志（末尾 256 KB） |

可选环境变量覆盖：

- `DSH_HOME`：覆盖 `~/.dsh` 根目录
- `DSH_SCHEDULE_NO_AGENT_DIR`：覆盖数据存储目录（默认 `<DSH_HOME>/schedule-no-agent`）
- `DSH_SCRIPTS_DIR`：覆盖允许的脚本目录（默认 `<DSH_HOME>/scripts`）
- `DSH_PYTHON`：覆盖 Python 可执行文件名/路径（默认 Windows 用 `python`，macOS/Linux 优先 `python3` 并回退 `python`）

## CLI

```bash
node scripts/job.mjs list
node scripts/job.mjs add --title "每日健康检查" --script health-check.py --interpreter python --timeout 600 --cron "25 7-17/10 * * *"
node scripts/job.mjs add --title "日报汇总" --script daily-report.py --interpreter python --timeout 600 --daily "16:20"
node scripts/job.mjs run scriptjob-xxxxxxxx
node scripts/job.mjs remove scriptjob-xxxxxxxx
```

`--script` 支持相对路径（相对 `~/.dsh/scripts`）或该目录内的绝对路径。

## 构建

仓库只提交源码，构建产物 `lib/` 与 `PATCH-INFO.json` 在 `.gitignore` 中，拉取代码后需先构建（零依赖，仅需 Node.js 18+）：

```bash
node scripts/build.mjs
# 或
npm run build
```

把 src/index.mjs → lib/index.js、src/scheduler.mjs → lib/scheduler.mjs、src/client.mjs → lib/client.js，
再写 cordis.patch.yml 与 PATCH-INFO.json。门禁（任一不过就退出 1）：

- 包名 / main / dsh.bundle.patch / dsh.client.platform 必须是 "web" / exports["./client"] 齐全；
- 没有 dependencies、peerDependencies、./tool 导出；
- lib/index.js 不导入任何 @deepseek-ai 包（静态或动态），且含 apply、五个工具名、/api/script-jobs 与 /api/script-jobs/update；
- lib/client.js 必须是 __ModuleLoader__.load 的普通脚本（不含 import / export），注册的模块 id 等于包名，
  且 require 只能出现 Web 壳的静态模块（react / react-dom / cordis / zod / client-store / ui-primitives 等；
  0.3.0 起这三个 ui 包也可以写 `/client` 形式，例如 `@deepseek-ai/dsh-client-ui-primitives/client`）；
- src/panel.css 必须定义 .sjc-page，且被内联进 lib/client.js（占位符 "__PANEL_CSS__" 必须被替换掉）；
- cordis.patch.yml 只有一条 insert，没有 disabled: true。

## 安装 / 卸载

本包沿用 DSH 本地/Git bundle 命名约定（`@dsh-local/dsh-schedule-no-agent-bundle`），无需发布 npm 即可通过 `link:` 接入 profile。

前置条件：DeepSeek Harness `>= 0.3.0-rc.1`、Node.js `>= 18`，以及脚本所需的 `python`/`python3` 或 `bash`。

1. 克隆并构建：

```bash
git clone https://github.com/Mxy-qm/dsh-schedule-no-agent.git
cd dsh-schedule-no-agent
node scripts/build.mjs
```

2. 编辑 `~/.dsh/profiles/desktop/package.json`（Windows 为 `%USERPROFILE%\.dsh\profiles\desktop\package.json`），在 `dependencies` 加一条 `link:` 指向本仓库路径，并把包名加进 `dsh.profile.bundles`：

```json
{
  "dependencies": {
    "@dsh-local/dsh-schedule-no-agent-bundle": "link:/path/to/dsh-schedule-no-agent"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@dsh-local/dsh-schedule-no-agent-bundle"
      ]
    }
  }
}
```

*（Windows 下 `link:` 路径请使用正斜杠，例如 `link:C:/path/to/dsh-schedule-no-agent`。）*

3. **完全退出 DSH**（托盘图标 → 退出；仅关闭窗口不够）再重新启动。

卸载（回滚）：把包名从 `dsh.profile.bundles` 和 `dependencies` 里去掉，完全重启即可。**不动任何其它插件**，随时可逆。

## 安全边界与免责声明

- **HTTP 鉴权边界**：`/api/script-jobs*` 注册在 DSH 宿主连接层（`ctx.connection.fetch.register`），受 DSH 的 `isTrustedRequest`、身份认证与 `owner` 权限校验保护，非 owner 无法访问。若配合反向代理或远程暴露插件使用，请确保仅向受信任的 owner 开放。
- **脚本路径约束**：`script_job_create`、`script_job_update`、面板 `/api/script-jobs/update` 以及 CLI `scripts/job.mjs add` 均强制校验脚本路径严格位于 `~/.dsh/scripts`（或 `DSH_SCRIPTS_DIR`）目录之内，阻止相对路径穿越（`..`）、兄弟目录前缀绕过与符号链接逃逸。
- **执行权限与环境变量**：脚本通过子进程直接以**当前操作系统用户的完整权限**运行，且**继承宿主进程的环境变量**（可能包含 API Key、本地凭证等），**没有沙箱隔离、也没有每次执行前的人工审批**。
- **提示词注入风险**：`script_job_create` / `script_job_update` 属于模型可调用工具，允许写入或调度 `~/.dsh/scripts` 下的脚本。若你在会话中处理不可信外部内容，存在被提示词注入诱导写入恶意脚本的风险。
- **自担风险**：本插件仅供受信任的本地环境使用；使用本插件执行任意脚本所导致的任何数据损失、权限泄露或系统影响均由使用者自行承担。

## DSH 升级后

本包不 fork 任何上游文件，所以升级后一般只需重新 `node scripts/build.mjs` → 完全重启 → 打开面板确认。
需注意本插件依赖多项 DSH 宿主内部约定（`ctx.tools.register`、`ctx.connection.fetch.register`、`sidebar.panellist` / `main` 插槽、`uiWorkspace.openSession`、`window.__ModuleLoader__.load`、`@deepseek-ai/dsh-client-ui-primitives/client`），DSH 大版本升级若调整这些接口，面板或路由可能失效（此时可先从 `bundles` 移除回滚）。

## 更新日志

- **0.7.0**：适配 DSH 0.3.0-rc.1 —— 客户端 require 改成 `@deepseek-ai/dsh-client-ui-primitives/client`；`package.json` 补 `dsh.client.inject` 与 `engines.dsh >= 0.3.0-rc.1`；暴露 `./locale/*.json` 友好名称；统一收紧 create/update 路径目录边界校验；补全跨平台 Python3 与 POSIX 进程组超时清理。
- **0.6.0（续）**：侧栏黄点有了落点——面板卡片新增「新运行」徽标与黄色左边框，看过该任务的运行记录后消失；「运行中」改用蓝色，与侧栏蓝点一致（黄=有新东西、蓝=在跑、红=失败）。
- **0.6.0**：错过的运行不再无声无息——启动时比对上次存的 `nextAt`，把离线期间到点的次数记成一条「跳过 N 次」（不补跑）；卡片、顶部汇总、运行记录浮层、输出日志都显示它。
- **0.5.9**：任务记录来源会话（建任务时自动取 `exec.agent.session.id`，卡片可点击跳转，编辑可清空）；`script_job_update` 支持 `session_id`。
- **0.5.8**：运行记录改成浮层内手风琴；侧栏状态点新增「运行中」蓝色呼吸点。
- **0.5.7**：整块运行历史移出卡片，改到右侧浮层，卡片高度不再被撑开。
- **0.5.6**：记录行压成一行（点开才看输出）；面板加版本自检（宿主 ≠ 面板时红条提示要真重启）。
- **0.5.5**：cron 表达式转人话；运行记录默认折叠、记录区限高。
- **0.5.4**：卡片结构化重排（标题行 / 事实药丸 / 文件行 / 输出块）；按钮图标换成宿主 primitives。
- **0.5.3**：样式抽到 `src/panel.css` 并支持热更新（改样式只刷新页面）；原生 `<select>` 白窗问题改为按钮组。
- **0.5.2**：对比度修正（次级文字改 `inherit + opacity`，不再写死中灰）。
- **0.5.1**：面板视觉层重做（居中栏、状态色边、按钮三态、focus 环、hover）。
- **0.5.0**：面板上线（列表 / 立即执行 / 暂停 / 编辑 / 删除 / 运行记录 / 侧栏红点 / 相对时间 / 耗时）。
- **0.4.0**：工具注册改为注册表要求的 JSON-Schema 形状，工具正式可用。
- **0.3.0**：改为零依赖**增量**插件，不再 fork 上游。

## 已知限制

- 面板可看、跑、停、删、**编辑**；**新建任务仍走工具或 CLI**（新建表单没做）。
- 错过的时间点**不会补跑**（只记账），因为脚本可能有副作用。真要「关机也准时跑」，得靠系统计划任务，插件不做。
- 运行记录只保留最近 20 条（含跳过记录）、每次每流 4000 字符；完整日志看 `output/<id>.log`。
- `every_seconds` 的定时以进程启动时刻为基准，DSH 重启会重新对齐。
- 超时终止：Windows 使用 `taskkill /T /F` 杀进程树；macOS/Linux 使用独立进程组 `kill(-pid, SIGKILL)`。

## 许可证与贡献

本项目基于 **MIT-NC / MITNC-1.0（MIT + NO CLAUDE）** 协议（`LicenseRef-MITNC-1.0`）发布，完整条款见 [LICENSE](LICENSE)。

- **对非排除方的 MIT 宽松授权**：除排除方外的任何个人与组织均可自由使用、复制、修改、合并、发布、分发、再许可及销售本作品（个人与商业用途均允许），只需保留版权声明与第 2 条排除条款的向下传递（flow-down）。
- **No Claude 排除条款**：不向 Anthropic, PBC 及其关联方、代表其行事的人员，以及其爬虫/模型/训练/评测/蒸馏管线（含 Claude、Claude Code、ClaudeBot 等）授予任何许可或权利，并明示保留文本与数据挖掘（TDM）退出权；衍生作品须继续保留该排除条款。
- **许可性质说明**：由于包含针对特定主体的排除限制，MITNC-1.0 属于自定义**源代码可用（source-available）**许可，而非 OSI 认可的标准开源（Open Source）许可证。

欢迎提交 Issue 与 Pull Request。
