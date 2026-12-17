# Stepcode-CLI-Bridge

**v3.2.1** 将本机 StepCode CLI 接到 Codex、支持 stdio MCP 的 Agent，以及能运行命令的工具。支持只读问答、代码审查、授权后的编程、任务跟进、文件切片和线程续接。Windows 版 Codex 支持右上角胶囊和内置右侧标签页，其他客户端可选独立面板，Antigravity 保留原生适配。

## 安装

需要 Node.js 20 或更高版本，以及支持 `step --mode rpc --include-live-events` 的 StepCode CLI。先在本机 StepCode 中配置好模型和账户。运行时无需安装 npm 依赖。Git 用于采集任务前后的文件差异。

```sh
git clone https://github.com/myklovenyzforever/Stepcode-CLI-Bridge.git Stepcode-CLI-Bridge
cd Stepcode-CLI-Bridge
node scripts/install.mjs doctor
```

### Codex

```sh
node scripts/install.mjs install codex
codex plugin list --marketplace stepcode-local
codex mcp get stepcode
```

安装器使用支持 `codex plugin` 命令的 Codex CLI。它按发行清单把文件复制到仓库内的 `.stepcode-local/marketplace`，注册本地插件源，并安装 `stepcode-cli-bridge@stepcode-local`。保留这个目录以便 Codex 刷新。更新源码后重复安装即可。若已有独立注册的同名 MCP 服务，请先核对来源，避免重复安装。

新开 Codex 对话后可以直接说「请用 StepCode 只读审查当前项目的改动，按文件和行号列出问题」。也可以指定插件技能 `$stepcode-cli-bridge:stepcode-bridge`。卸载使用 `node scripts/install.mjs uninstall codex`，对话历史和 StepCode 账户配置会保留。

### Windows Codex 右上角胶囊和内置右侧栏

安装插件后，在本机执行一次以下命令。切换到此模式时会停用独立桌面和托盘图标。

```sh
node scripts/install.mjs codex-ui on
```

- 进入 Codex 对话后，右上角窗口控制按钮左侧会出现 StepCode。若刚升级的客户端尚未加载新版 MCP，可新开 Codex 对话。点击左端切换当前 StepCode 对话开关，点击中部模型名打开右侧「StepCode · 控制面板」，点击右端刷新额度。
- 点击胶囊中间的模型名，在右侧「账户与设置 → 界面风格」选择 **Codex** 或 **AGY 经典**，胶囊和面板会一起切换。Codex 默认为紧凑样式，选择会在本机记住。Antigravity 和独立桌面共用另一份风格偏好，默认沿用 AGY 经典。颜色模式可单独选择跟随系统或宿主、浅色或深色。
- Codex 样式的右侧圆环和百分比表示当前账户的剩余额度。点圆环可刷新，在「账户与设置」中可分别核对各账户的余额、查询时间与额度池。未配置额度接口时自动收起该区域，查询出错时保留重试入口。长模型名在胶囊内以省略号收尾，完整名称可在面板中查看。
- 面板在 Codex 内置浏览器标签页中运行，支持收起、重新打开和调宽。胶囊和面板自动跟随 Codex 窗口当前显示的聊天。开关、服务商和模型、思考档位、权限、胶囊可见性及任务按聊天 ID 独立保存。新聊天首次建立关联时使用新对话默认设置。
- Windows 适配器通过辅助功能读取 Codex 外层文档标题，在本机 Codex 对话索引中查找唯一的聊天 ID，按 ID 保存设置。不会读取对话正文。重名无法定位时会暂停操作，请为聊天设置不同的名称。空白页或索引尚未更新时会等待识别。支持内置 SQLite 的 Node.js 版本可直接查询本机线程元数据，旧版可回退到 `session_index.jsonl`。
- 历史默认只看当前聊天。切换到「全部对话」可以按标题、项目、次数和时间查找记录。「旧版连接」保留没有可靠聊天 ID 的旧记录，不按项目自动合并。
- 后台工具调用以发起请求的线程为准。Windows Codex 桌面版会优先采用宿主提供的线程身份。若宿主没有提供，插件会提示调用方传入当前终端的 `CODEX_THREAD_ID` 作为 `conversationId`，避免误用其他聊天的权限。
- 窗口控件通常由本机 Codex MCP 连接管理。为兼容升级前已打开的 Codex，命令可在当前进程存活期间临时托管界面，退出 Codex 时自动结束。插件通过 Windows 子窗口和辅助功能接口操作受支持的标题栏与空白标签页。无需独立 Electron、托盘图标或调试端口。未修改宿主程序文件。此适配验证于 Windows 商店版 OpenAI.Codex 26.1212.5555.0 的中文界面，界面名称或结构变动可能影响自动打开。请在 Codex 前台对话中点击胶囊。
- 面板仅监听本机回环随机端口。打开时使用 30 秒内有效的一次性票据，验证后移除地址片段。Hub 令牌留在 MCP 进程内。新的 MCP 连接接管后旧标签可能失效，可关闭旧标签再点击胶囊。
- 运行 `node scripts/install.mjs codex-ui status` 查看启用、运行与面板连接状态，`codex-ui panel` 请求打开面板，`codex-ui off` 停用此界面。再次执行 `codex-ui on` 可恢复显示，保留任务授权。该模式与下方通用独立桌面模式互斥。

### 其他宿主可选的独立悬浮胶囊和控制面板

如需独立窗口和托盘图标，可选择通用桌面组件。首次启用运行以下命令，之后每次启动通用 MCP 服务时会自动检查并唤起已启用的桌面组件。无需向宿主页面注入脚本，也无需打开宿主调试端口。

```sh
node scripts/install.mjs desktop on
```

- **胶囊**保留原有开关、图标、模型、思考档位和额度。运行任务时会显示计时和输出速度。点击左侧开关可启停所选对话，关闭时会请求取消该对话的进行中任务。点击中间区域打开面板，点击右侧刷新额度。拖动最左侧六个点调整位置，重启后保留偏移。
- **独立面板**复用工作台、历史、账户与设置。通过顶部下拉框锁定最近的一个 StepCode 对话，选择「自动」恢复跟随最近一次工具调用。切换宿主聊天标签本身不会触发 MCP 通知，操作开关或修改权限前请核对面板里的对话标识。只需让 Agent 调用 `stepcode_models` 即可将对应对话带到前台。若多条聊天共享 MCP 连接，请显式传入不同的 `conversationId`。
- **窗口跟随**在 Windows 下识别前台 Agent 进程和窗口边界，切换到其他应用时隐藏胶囊。可在面板中改为「始终置顶」。系统不支持跟随或 Windows 窗口监视器不可用时使用独立置顶模式。选择「复位」恢复默认位置。「账户与设置」可选择停靠在窗口顶部或底部。
- **隐藏和恢复**可按对话操作，也可通过托盘菜单重新显示。关闭面板只隐藏面板窗口。运行 `desktop off` 停用桌面组件并取消随 MCP 自动启动，原有授权和任务记录保留。升级前可先停用，完成安装后重新启用。

| 命令 | 作用 |
| --- | --- |
| `node scripts/install.mjs desktop status` | 检查运行时、启用状态、胶囊可见性以及界面实际收到的对话和开关状态 |
| `node scripts/install.mjs desktop panel` | 打开独立面板 |
| `node scripts/install.mjs desktop show` | 恢复胶囊显示，保留当前对话的任务授权 |
| `node scripts/install.mjs desktop off` | 停用桌面组件，保留 MCP 服务 |

首次启用会通过 curl 从 Electron 官方 GitHub Releases 下载匹配系统的 Electron 45.8.1，核对固定 SHA-256 后解压至通用数据目录的 `runtime/`。桌面运行时支持 Windows、macOS 和 Linux 的 x64、arm64 包，解压分别使用 tar.exe、ditto、unzip。仅使用 MCP 或 AGY 适配无需下载。窗口数据保存在本机，面板通过独立应用内协议复用原有 Hub 接口，不新增 Web 监听端口。

### 其他 Agent

| 宿主能力 | 接入方式 |
| --- | --- |
| Agent Plugins 1.0 | 加载仓库根目录的 `plugin.json`、`mcp.json`、`skills/`。 |
| 本地 stdio MCP | 运行 `node scripts/install.mjs config`，将输出的 `stepcode` 条目合并到客户端的 MCP 配置，保留其余服务。输出使用本机 Node 和脚本的绝对路径，仓库需保留。 |
| 希望使用独立运行副本 | 运行 `node scripts/install.mjs install mcp`，使用自检后打印的配置。文件安装到通用数据目录的 `plugins/stepcode-cli-bridge` 下。用 `uninstall mcp` 移除发行文件。 |
| 可执行本地命令 | 用 `node mcp/server.mjs --call 工具名`，从标准输入传入一份 JSON，标准输出返回一份 JSON。 |
| Antigravity | 运行 `node scripts/install.mjs install agy` 后重新加载插件。沿用 `agy-stepcode-bridge` 内部 ID、原生面板及原有对话授权。卸载使用 `uninstall agy`。 |

标准 MCP 启动命令是 `node`，参数是 `mcp/server.mjs` 的绝对路径。客户端只接受 HTTP 或完全不能运行本地进程时，需要另配受信任的 stdio 适配器。内部 Hub 的回环 HTTP API 不能用作远程 MCP 地址。

以下命令可在 PowerShell 或 Bash 的项目根目录执行。第一条只检查授权和默认值，第二条通过 StepCode 发送模型请求，可能消耗账户额度。

```sh
echo '{"conversationId":"review-42"}' | node mcp/server.mjs --call stepcode_models
echo '{"conversationId":"review-42","mode":"review","prompt":"只读检查当前项目的错误处理。","waitSec":20}' | node mcp/server.mjs --call stepcode_run
```

## 对话、工作区与权限

- 通用模式在新的数据目录中默认启用，权限为 `read-only`。除启用窗口适配的 Windows Codex 外，优先使用请求的 `conversationId`，其次是非空的 `STEPCODE_BRIDGE_CONVERSATION_ID`、`CODEX_THREAD_ID`，均缺失时为本次 MCP 连接生成随机 ID。每个结果都会返回 ID。多个聊天共用一条连接时，为每个聊天传入独立、稳定的 ID。重连或通过命令行跟进时传回同一 ID。
- 调用 `stepcode_run` 时建议传项目绝对路径 `cwd`，尤其是从插件目录启动的客户端。相对文件路径按项目目录解析。只读限制 StepCode 的工具能力，`cwd` 不是文件系统隔离边界。仅向受信任的本地 Agent 开放插件。
- 通用模式下可在 Codex 右侧栏、独立控制面板或本地终端管理单个对话权限。将下方示例的 `review-42` 替换为 `stepcode_models` 返回的 ID。关闭对话也会请求取消正在运行的任务。

```sh
node scripts/install.mjs access review-42 off
node scripts/install.mjs access review-42 read-only
```

需要写入时，用户可以显式执行 `node scripts/install.mjs access review-42 full-access`。**该权限允许执行命令并写入项目以外的位置**，会持续生效，完成后可改回 `read-only`。模型参数不能提升权限。问答与审查始终使用只读工具。

Antigravity 模式仍按显式对话 ID、已登记窗口、唯一匹配的工作区确定归属。新对话初始关闭，可通过胶囊或侧栏授权。草稿预授权绑定窗口和草稿，十分钟内首次登记新对话时生效。通用客户端无需安装 Antigravity，启动时也不会探测或注入它的调试窗口。

## 环境变量

| 变量 | 用途 |
| --- | --- |
| `STEPCODE_ELECTRON_ARCHIVE` | 离线安装时指定匹配当前平台的官方 Electron 45.8.1 ZIP 路径，仍执行哈希校验。 |
| `STEPCODE_BRIDGE_WINDOWS` | Windows 前台窗口进程名列表，不带 .exe，以英文逗号分隔。默认识别 ChatGPT、Codex、Claude、Cursor、Code、Windsurf 和 WindowsTerminal。 |
| `STEPCODE_BIN` | 指定 CLI 可执行文件或 JS 入口。默认查找 StepCode 配置目录的 `bin/step[.exe]` 和系统 PATH。 |
| `STEPCODE_HOME` | StepCode 配置目录，默认 `~/.stepcode`。 |
| `STEP_API_KEY` | 仅官方来源可隐式继承。自定义来源须显式绑定凭据。 |
| `STEPCODE_BRIDGE_DATA_DIR` | 通用数据目录默认 `~/.stepcode-cli-bridge`，用于保存任务、对话、设置和 Hub 租约。使用不同账户或需要单独历史的客户端应使用不同目录。 |
| `STEPCODE_BRIDGE_CONVERSATION_ID` | 在客户端能提供稳定的对话标识时设置。 |
| `STEPCODE_BRIDGE_MAX_WORKERS` | RPC 并发数，默认 6。 |
| `STEPCODE_BRIDGE_DRAIN_GRACE_MS` | 最后一个客户端退出且有任务运行时的重连宽限期，默认 45000 毫秒。命令行分次调用时及时用 `stepcode_wait` 跟进。 |
| `STEPCODE_BRIDGE_HOST=antigravity` | 由 Antigravity 适配器设置。沿用 `~/.gemini/antigravity/sidecar_data/agy-stepcode-bridge` 和旧的 `AGY_STEPCODE_*` 设置。 |
| `ANTIGRAVITY_GEMINI_DIR`、`AGY_STEPCODE_DISABLE_CDP=1` | 自定义 Antigravity 根目录或关闭胶囊注入。 |

## Antigravity 专用面板

**胶囊**高 24px，采用固定自然宽度（不做自适应缩窄，也不设下拉菜单），可与 Codex 胶囊稳定并排。固定展示「开关（开/关）」「Logo」「模型」「思考档位」「常驻额度百分比（整块按键点击直接刷新额度，刷新时图标旋转）」；当前对话有任务运行时额外显示「执行时长」与实时「输出速度（t/s）」，空闲时自动隐藏时长与速度。点击中段可直接打开右侧面板。

隐藏范围有当前对话、当前草稿和所有窗口三种。在右侧面板顶栏点击「隐藏胶囊」只作用于当前对话或当前新建页草稿；选择「撤销」会重放 Hub 返回的原始操作，恢复先前的可见状态和停靠方式。「账户与设置」提供显式的所有窗口总开关。

右侧面板采用 36px 紧凑顶栏，在 360、400 和 460px 窄栏宽度下均可流畅使用。Logo 右侧并排直达「测试连接」「隐藏/显示胶囊」「本地诊断」三个独立按键。三个标签页支持左右方向键以及 Home、End 切换。

| 视图 | 常用操作 |
| --- | --- |
| 工作台 | 上方默认展开本对话模型、思考档位（支持「按需分配」及上限）与权限配置；下方查看当前任务回复、带类型图标与时间线导轨的关键步骤及按 hunk 分块的文件差异（支持换行切换与复制补丁）。右下角提供纯箭头回顶（↑）/ 到底（↓）按钮，纠偏草稿按任务保存并沿用原请求 ID。 |
| 历史 | Codex 默认仅当前对话，其他宿主默认按对话分组展示（当前对话置顶展开），支持切换「全部对话 / 仅当前对话」，并按状态、日期、模型、预览、路径或 Job/Thread ID 筛选。「加载更早」按游标读取下一页，点开详情可预览最近五条消息、在原线程继续或派生分支。 |
| 账户与设置 | 并排比较账户和额度池，切换当前服务商，迁移旧权限，设置外观和新对话默认值。「本地诊断」展示持久化、配置事务和 CDP 状态。 |

轮询跟随当前视图。任务详情用 `sinceRevision` 跳过相同版本，运行时长由本地时钟更新。选择回复文字或使用中文输入法编辑时，刷新保留阅读和输入位置。

## StepCode 模型与读写权限

插件沿用本机 StepCode 账户和模型。以下为 Step 5 示例，可通过 Antigravity 面板或直接编辑 `~/.stepcode/config.toml` 顶层字段设置默认模型与思考档位：

```toml
defaultProvider = "stepfun"
defaultModel = "step-5"
defaultThinkingLevel = "max"
```

- `step-5` 与 `stepfun/step-5` 均可用于调度。模型目录优先秒读本地配置，同时在后台通过 RPC 补充完整模型元数据（若 `~/.stepcode/config.toml` 配置了外部 MCP 服务导致冷启动较慢，首次 `get_state` 最多等待 45 秒）。
- 选择「按需分配」可分别启用模型或思考档位的自动选择，也可点击「模型与档位按需分配」同时启用。未指定模型时沿用 `config.toml` 的默认模型。Step 5 的自动思考档位默认取 `high`，受「自动调档上限」`high` / `xhigh` / `max` 约束。Flash 等模型会采用上限内最高的兼容档位。
- 「同步模型与档位到 CLI」将固定选项写入 `config.toml`。智能选项保留 CLI 原值。

### 执行权限与旧配置迁移

| 权限 | StepCode worker 实际行为 |
| --- | --- |
| `read-only`（默认） | 只启用 `read,grep,find,ls`，拒绝非交互式写操作审批。`ask` 和 `review` 始终使用这一档。 |
| `full-access` | 允许执行命令并自动批准写操作，写入范围可以超出 `cwd`。在当前对话或新对话默认设置里明确选择。 |

读取旧 `workspace-write` 配置时会标记「权限待确认」。执行 `code` 任务会返回 `SANDBOX_CONFIRMATION_REQUIRED`。在控制面板选择任一新档位可完成迁移，单次显式传入 `confirmFullAccess: true` 仅对此次旧配置任务放行。模型锁定项 `uiLockOverride` 与 `forceModel` 仅影响选模和思考档位。

worker 按工作目录、权限和账户复用，复用前核对会话身份。池中最多保留三个空闲 worker，空闲二十分钟后回收。已提交的任务发生协议失联时，可从 `unknown_outcome` 的 `recovery` 查看线程，核对工作区后决定是否重试。

## API 接入与科研计划费用端点说明

在 StepCode CLI、Codex 右侧栏、独立面板或 Antigravity 侧栏「账户与设置 → 配置服务商」填写 provider、模型 ID、Base URL 和密钥。改动模型来源（协议、主机或端口）时，原绑定未覆盖新来源会返回 `CREDENTIAL_REBIND_REQUIRED`。可为新来源重新提供密钥，或明确更新允许的来源。

- 模型凭据优先读取当前服务商在 `models.json` 中的绑定，其次是该服务商在 `auth.json` 中的条目。密钥框留空可保留已有绑定。写入使用带版本记录的多文件事务，失败时核对版本后回滚。启动时发现未完成事务会在诊断中提示。
- `stepfun` 可在其模型来源下自动查询 `/desk/v2/open/cost`。自定义服务商按账户配置 `costApiUrl`，可单独绑定 `costApiKey`。跨来源发送费用凭据需要对目标来源显式同意。返回值解析 `usage_summary` 和全部 `budget_pool_usages`，常规查询缓存 30 秒。
- `quotaStatus` 的 `ok` 可伴随真实零余额。`no_cost_endpoint`、`unbound_key`、`cross_origin_blocked`、`error` 分别表示缺少端点、未绑定密钥、跨源受阻和查询失败。这些状态的 `balance` 为 `null`。

### 二次开发与回归测试

费用响应解析位于 `lib/stepcode-quota.mjs`，凭据与事务位于 `lib/stepcode-config.mjs`。修改后可从仓库根目录运行以下命令。

```sh
node scripts/install.mjs doctor
node --test tests/bridge.test.mjs
```

`npm test` 使用同一个聚合入口。排查单个领域时，运行 `node --test tests/<文件名>`。

| 文件名 | 覆盖范围 |
| --- | --- |
| `security-scope.test.mjs` | 权限迁移、草稿认领、作用域、账户绑定、额度及显隐回执 |
| `protocol-runner.test.mjs` | 真实 stdio MCP 与鉴权 daemon、Steer、Git 前后差异、失联恢复和文件切片 |
| `store-persistence.test.mjs` | 模型与调档、用量和费用基线、分组分页、归档预算、worker 排队与事务恢复 |
| `cdp-capsule.test.mjs` | 回环 WebSocket 分片、调试实例发现、VM 页面与 Shadow DOM、热重载及卸载 |
| `ui-behavior.test.mjs` | Sidecar 路由与安装清单、无头浏览器的布局、对比度、键盘和交互 |

测试使用项目内的临时工作区、模拟 StepCode RPC 与回环费用端点。运行完整回归需要 Git。系统浏览器以 `--headless=new` 和独立配置目录打开回环页面，通过 `POST /report` 返回结果，退出时清理进程与配置目录。缺少系统 Chrome、Edge 或 Chromium 时，仅跳过浏览器启动项。

## MCP 工具列表

| 工具 | 用法说明 |
| :--- | :--- |
| `stepcode_models` | 默认返回对话授权、有效模型与权限等轻量信息。传 `compact: false` 获取模型目录、各账户额度及诊断，`forceRefresh: true` 可刷新目录与额度。 |
| `stepcode_run` | 按对话提交 `prompt`，可指定 `cwd`、附件、`ask` / `review` / `code`、`threadId` 或 `sessionKey`。`waitSec: 0` 立即返回任务 ID。 |
| `stepcode_wait` | 等待任务，或用 `steer` 与稳定的 `requestId` 追加指令。回执区分排队、已送达、重复、已结束。也可传 `cancel: true`。单次前台等待最多 120 秒。 |
| `stepcode_read_slice` | 按工作区解析路径，读取带行号的 UTF-8 / UTF-16LE 文本。`maxBytes` 计入行号与换行，`hasMore` 指示还有内容。 |
| `stepcode_sessions` | 列出会话、预览最近消息、读取、压缩、创建分支或关闭当前对话的线程。 |
| `stepcode_ui` | 获取当前对话开关、运行任务与 Hub 状态。传 `openPanel: true` 可请求打开已启用的 Codex 右侧标签页或独立面板。Antigravity 返回侧栏链接。 |

任务结束时默认返回 `replyPreview`、`outputLength`、变更文件和差异统计。用同一 `conversationId` 和 `jobId` 调用 `stepcode_wait`，按需传 `includeFullOutput: true` 读取已归档正文，或传 `includeDiff: true` 读取逐文件补丁。通用模式同时提供文本 JSON 和 `structuredContent`，Antigravity 的大字段仅出现在 `structuredContent`。归档预算和采集上限可能截断内容。Git 差异比较任务前后的工作树与暂存区，包含这段时间发生的外部修改，`diffAttribution` 会标明观察完整性。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
