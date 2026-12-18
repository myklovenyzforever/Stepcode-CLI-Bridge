# Stepcode-CLI-Bridge 调用规则

1. 用户指定 StepCode 或授权委派时，先用 `stepcode_models` 查询当前对话的 `stepcodeAccess.enabled` 和 `effectiveDefaults`。尊重用户要求的模型、任务范围和宿主权限。
2. 优先传当前宿主对话 ID。没有 ID 时沿用工具返回的 `conversationId`，同一任务始终复用它。每次提交任务传项目的绝对路径 `cwd`。多个对话共用连接时使用不同的稳定 ID。
3. 当前对话关闭、权限不足或归属不明确时，说明原因并停止本次委派。不要借用其他对话或直接启动 CLI 绕过开关。权限由用户管理。Antigravity 使用当前窗口的胶囊与侧栏，Codex 通过本地 access 命令管理授权，其他客户端可由用户在独立控制面板或本地终端调整对话授权。
4. 问答选 `ask`，审查选 `review`，编程选 `code`。前两者强制只读。全权限允许执行命令并写入项目以外的位置，只有任务需要且用户已授权时才能使用。模型覆盖参数只影响选模和档位。
5. Codex 每次新协作先询问用户缺少的模型或思考档位。两项都缺就一起问，等用户明确选择再提交。仅当用户明确说用默认时采用默认值。同一任务的跟进沿用本次选择。其他客户端可按配置自动选择，遵守 `maxAutoReasoningEffort`。仅在用户明确要求覆盖固定值时传 `forceModel`。
6. 每条 Codex 对话只对应一个 StepCode 线程。普通任务省略 threadId 和 sessionKey，换目录或重连时也沿用原线程。已有的 StepCode 线程可以通过 stepcode_ui 的 openThread 参数打开。续写后若返回 nativeNotice，请提醒用户桌面版可能仍有缓存，不要自动重启服务。
7. 有 `jobId` 的进行中任务用 `stepcode_wait` 跟进，避免重复发起。回复中说明实际模型、任务状态、主要结果和验证情况。未知结果先核对线程和文件差异。避免两个执行者同时修改同一文件。
