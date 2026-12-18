---
name: stepcode-bridge
description: Use Stepcode-CLI-Bridge for StepCode collaboration, review, model checks and task follow-up. 在 Codex 中与 StepCode 协作时，先询问用户缺少的模型或思考档位，每条 Codex 对话只续接一个 StepCode 线程。
---

# Stepcode-CLI-Bridge

1. 用户点名 StepCode 或明确委派时，先调用 `stepcode_models` 读取 `stepcodeAccess.enabled`、`effectiveDefaults` 与 `conversationId`。Codex 中，优先使用宿主传递的线程身份。若收到 `CONVERSATION_REQUIRED`，在本对话的终端读取 `$env:CODEX_THREAD_ID`，传入该值作为 `conversationId` 重试。不得从当前前台窗口、工作目录或上次调用猜测身份。其他客户端多对话共用同一连接时，优先传宿主提供的唯一对话 ID。没有宿主 ID 时，保留服务返回的 ID 并在后续调用中复用。不要把 StepCode 的 `threadId` 当成宿主对话 ID。
2. 只在当前对话已启用时委派，尊重宿主和用户的文件与权限边界。不要自行提升权限、切换对话绕过限制或在未授权时传递私密资料。全权限可执行命令并写入项目目录外。若权限不足，告知用户当前对话 ID 和所需权限。
3. 在 Codex 中，每次用户要求新协作时，先核对用户这次指定的模型和思考档位。两项都缺就一起问，只缺一项就只问那项。等用户明确回答后再调用 `stepcode_run`。可以列出当前默认值供选择，禁止自行用默认值、全局偏好、上次选择或工具示例补齐。用户明确说“用默认”时，按要求从 `effectiveDefaults` 取值。同一项协作的后续步骤沿用这次选择。查询状态、打开会话、跟进已有任务直接执行。
4. Codex 对话与 StepCode 线程一一对应。提交时省略 `threadId` 和 `sessionKey`，改名、切换工作目录、换模型或重连后继续原线程。仅当多个旧线程需要消歧时，按用户选择传入 `threadId`。使用隔离的测试目录和模拟 RPC 做回归测试，避免在用户的工作区创建测试会话。
5. 使用 `stepcode_run`，传当前项目的绝对路径 `cwd`、清楚的 `prompt` 和模式。问答用 `ask`，审查用 `review`，这两种模式只读。编程用 `code`。Codex 必须显式传用户选定的 `model` 和 `reasoningEffort`。用户指定覆盖固定值时传 `forceModel: true`。
6. 对 `running` 状态使用相同的 `conversationId`、`jobId` 调用 `stepcode_wait`，直到终态。复核结果并报告实际模型、状态和验证情况。不要在等待期间重复提交任务或并发编辑同一文件。

## 查询和运行

`stepcode_models` 默认返回授权和有效参数。传 `compact: false` 获取模型及账户额度，`forceRefresh: true` 刷新。用 `providersSummary` 查看各账户的 `quotaStatus`、`pools` 和 `checkedAt`。用 `stepcode_ui` 查询运行状态。Windows Codex 仅在任务完成写入后按需打开本机 StepCode 桌面版。查询、切换聊天和轮询不会弹窗。用户要求重开时调用 `stepcode_ui({openThread:true, conversationId})`。返回 `nativeNotice` 时提醒用户桌面缓存可能需要手动刷新，勿自动重启服务。不要将 `pending` 或 `opened` 说成已选中线程，只有 `selected` 表示已核对标题。其他宿主可用 `openPanel:true` 打开已启用的独立面板。Antigravity 返回侧栏入口。

```json
{
  "conversationId": "<current-conversation>",
  "cwd": "<absolute-project-path>",
  "mode": "review",
  "model": "<user-selected-model>",
  "reasoningEffort": "<user-selected-effort>",
  "prompt": "检查读取逻辑的边界条件并给出行号。",
  "files": [{ "path": "src/reader.js", "startLine": 80, "endLine": 160 }],
  "waitSec": 15
}
```

将上述参数传给 `stepcode_run`。相对附件按任务工作目录解析。`stepcode_read_slice` 接受 `path`、`startLine`、`endLine`、`maxBytes` 及相同的对话来源。遇到行内截断可提高字节预算，单次最多 49152 字节。

## 等待与线程

- `stepcode_wait({ conversationId, jobId, waitSec: 30 })` 可重复调用。运行中的任务沿用同一个 jobId。终态摘要提供 `replyPreview`、`changedFiles`、`diffStat` 和可用性标志。传 `includeFullOutput: true` 读取归档回复，传 `includeDiff: true` 读取补丁。完整字段位于 `structuredContent`。
- 追加指令传 `steer` 与本次操作的 `requestId`，重试复用该标识。查看 `deliveryState` 判断排队、送达、结束或重复。取消用 `cancel: true` 并检查 `cancelAccepted`。
- `stepcode_sessions({ conversationId, action: "preview", threadId, previewLimit: 5 })` 查看最近消息。`list` 列出当前对话的线程，`read` 取全量，`compact` 压缩，仅在用户要求解除绑定时使用 `close`。其他宿主可以用 `fork` 创建分支。

## 错误处理

| 返回值 | 处理 |
| --- | --- |
| `CODEX_SELECTION_REQUIRED` | 按 `details.missing` 询问用户，收到明确选择后再提交。 |
| `CODEX_SELECTION_MISMATCH` | 核对锁定值与模型支持的档位。若组合不可用，先询问用户。 |
| `AMBIGUOUS_THREAD` | 列出当前对话的旧线程，让用户指定一条继续。 |
| `CONVERSATION_REQUIRED` | 核对宿主当前对话，补充来源后重试。 |
| `STEPCODE_DISABLED` | 等待用户在当前对话开启开关。 |
| `SANDBOX_CONFIRMATION_REQUIRED` | 请用户迁移到 `read-only` 或 `full-access`。仅在已明确授权本次全权限后传 `confirmFullAccess: true`。 |
| `SANDBOX_PERMISSION_DENIED` | 当前策略限定只读。需要写入时由用户修改对话权限。 |
| `PROVIDER_KEY_UNBOUND` / `cross_origin_blocked` | 核对账户、模型来源与费用来源，再由用户绑定密钥或授权跨来源费用请求。 |
| `unknown_outcome` | 按 `recovery` 检查线程最近消息、Git 变化和 `diffNote` 后决定是否重试。 |
