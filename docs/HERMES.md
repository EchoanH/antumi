# Hermes Agent

Antumi 以 ACP（Agent Client Protocol）驱动 Hermes Agent：`hermes acp`，标准协议，无扩展。

## 运行要求

- Hermes Agent 0.23 以上（自带 `hermes acp` 子命令）。
- 凭证沿用 Hermes 自己的配置（`hermes model` 配置的 provider），Antumi 不注入模型服务商。
- 会话绑定启动目录；恢复走标准 `session/load`（会重放历史）；分叉走标准 `session/fork`（整段）。

## 权限与边界

Hermes 的 ACP 会话模式是它的编辑审批策略（configOptions 里的 `edit_approval_policy` 是同一设置的另一种写法，Antumi 不看它），经标准 `session/set_mode` 切换，映射到 Antumi：

| Antumi | Hermes | 含义 |
|---|---|---|
| ask | `default` | 编辑前、危险命令前询问 |
| acceptEdits | `accept_edits` | 工作区与临时目录编辑自动放行，敏感路径仍询问 |
| auto | `dont_ask` | 本会话文件编辑自动放行，敏感路径与危险命令仍询问 |

Hermes 没有规划模式和全部放行模式：危险命令与敏感路径的询问是它的安全底线，任何模式下都会发出（标准 `session/request_permission`，选项 `allow_once` / `allow_session` / `allow_always` / `deny`）。

它不能用作只读成员或只读委派：任何模式下，它不认为危险的命令都直接运行、不询问，Antumi 拦不住其中写文件的那些。

模型与推理档位（reasoning_effort）在会话 configOptions 里，Antumi 从会话状态读取。

## 参考与验证

- 测过的 CLI：Hermes Agent 0.23.5（Linux x64）。协议为 ACP v1 标准握手：`initialize`（`loadSession: true`、`sessionCapabilities: {fork, list, resume}`）→ `session/new`。Hermes 的 `authMethods` 是以当前服务商命名的一项（如 `custom`、`deepseek`）和终端配置入口 `hermes-setup`，`session/new` 不要求先认证，所以 Antumi 不发 `authenticate`。
- fixture（`packages/core/src/agents/hermes/fixtures/`）用真实 `hermes acp` 进程经 `AcpDriver` 录制，见 `hermes-recordings.md`；本机路径与用户名已替换。
- 录制脚本为 `hermes-record.test.ts`，默认跳过，`RUN_HERMES_RECORD=1` 时真跑。
