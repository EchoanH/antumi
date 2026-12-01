# TRAE CLI

Antumi 通过官方 `traecli acp serve` 接入字节跳动的 TRAE CLI 2.0，复用通用 ACP driver。支持聊天、任务、预约运行、原生会话恢复、图片输入、权限审批、提问和计划审批；模型读取 CLI 实际返回的选项。

## 运行要求

- 安装 TRAE CLI 2.0（命令是 `traecli`）：macOS 和 Linux 上运行官方安装脚本 `sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"`，Windows 上在 PowerShell 里运行 `irm https://trae.cn/trae-cli/install_v2.ps1 | iex`，也可从 设置 → 外部智能体 一键安装。脚本在 macOS 和 Linux 上把 `traecli` 装进 `~/.local/bin` 并询问是否把它加进 shell 的 PATH，在 Windows 上装进 `%LOCALAPPDATA%\Programs\TraeCLI\bin`。三个平台装出来的都开着自动更新。
- 按 0.217.0 验证，低于这个版本时提示升级；TRAE CLI 1.0 不支持 ACP。
- 在终端运行 `traecli login` 登录。Antumi 不代办登录、不读取或修改它的凭据；环境检查用 `traecli login status` 看是否已登录，未登录时新建会话会提示先在终端登录。
- 默认数据目录是 `~/.trae`，尊重 `TRAE_HOME`。
- 升级：用官方安装脚本装在 `~/.local/share/traecli`（Windows 是 `%LOCALAPPDATA%\TraeCLI`）下的，设置 → 外部智能体 用 `traecli update` 升级，最新版本读安装脚本自己的发布信息（`v2/public/stable/latest.json`）。安装时带了 `--no-auto-update`（Windows 是 `-NoAutoUpdate`），或用离线包安装的，装出来的 `trae-installation.json` 里 `auto_update` 是 `false`，`traecli update` 会回「Updates are disabled for this installation」而拒绝；这种安装重新运行安装脚本（不带那个开关）升级，就会重新开启自动更新。

## 多账号与额度用完自动换号
TRAE CLI 的登录在 `<TRAE_HOME>/cli/auth.json`（`TRAE_HOME` 默认 `~/.trae`），所以 设置 → 账号 里添加的每个 TRAE 账号都用自己的 `TRAE_HOME`：`~/.antumi/agent-accounts/trae/<账号id>`，在终端里用 **个人账号**登录，添加时可以选 **国内版（trae.cn）或国际版（trae.ai）**。

登录运行的是 `traecli --enable personal_user_login login --personal`，而不是 `traecli login`：不带参数的 `traecli login` 打开的是企业版 SSO 登录页（`console.enterprise.trae.cn`），个人账号在那里登不进去。个人登录是 TRAE CLI 里一个没有写进帮助的功能，要用 `--enable personal_user_login` 打开（只对这一次命令生效，不写账号目录里的 `traecli.toml`），`--personal` 也不在 `traecli login --help` 里。官方文档写的是「仅 TRAE 企业版的旗舰版套餐客户可使用 TRAE CLI 2.0」，个人账号能用只是实际行为，TRAE 随时可能收掉，到时这一步会失败。国际版要同时设两个变量：`TRAECLI_LOGIN_URL=https://www.trae.ai`（登录页）和 `TRAECLI_ACCOUNT_API_HOST=https://api-sg-central.trae.ai`（登录页发的授权码要去哪个接口换令牌；这是 trae.ai 登录成功后自己告诉客户端的接口主机，`api.trae.ai` 上没有这个接口，会回 404）。只设前一个，授权码是 trae.ai 发的，却被拿去国内的 `api.trae.com.cn` 换，会得到 `Trae personal token exchange failed with status 400`。换令牌请求的主机是用一个只记录、不转发的本机代理看到的，没有用真实授权码；登录成功后 CLI 之后调模型用的是国际接口，还是靠这两个变量，没有用真实的国际账号验证过。选的站点记在这个账号上，之后「重新登录」沿用它。

授权页用的是浏览器里已登录的 TRAE 账号：如果浏览器里已经登着某个账号，页面会直接用它授权，新添加的账号槽里就是同一个人。授权页的网址里没有可以要求「换个账号」的参数，所以要添加另一个账号，先在浏览器里退出当前账号，或把登录链接复制到无痕窗口里打开。登录完成后，Antumi 会比较各账号登录信息里的用户名，和已有某个账号相同的，这个新添加的账号会被撤销（不会留下重复的账号，否则额度轮换会在同一个账号的两个槽之间来回换），并提示「这和某某是同一个账号，没有添加」。已有账号重新登录自己不算重复。

登录进行中，设置 → 账号里会出现「打开登录链接」和「复制链接」：链接取自 `traecli` 打印的原文，所以终端把它折成几行也是完整的一条；要用另一个账号登录时，把链接复制到无痕窗口里打开。终端里的网址也可以直接点击。

添加账号时如果登录没有完成（关掉终端、取消授权、登录失败），这个新账号会被自动删掉，不会留一个没登录的名字；这一条对所有在终端里登录的智能体都一样。账号目录里只有登录凭据（`cli/auth.json`）是自己的，配置 `traecli.toml`、技能、模型服务商、插件、钩子和会话历史、数据库都链接到本机目录，所以换号后原来的会话能接着用，设置也不用重配。本机账号继续用 `~/.trae`。账号的名称取自它登录信息里的用户名，只读这个字段，不读令牌。

TRAE 不提供额度查询，Antumi 读不到各账号还剩多少，所以换号只看「这个账号被拦下了」：一轮因为 `You have exceeded your usage quota for this period`、`model quota exceeded` 这类额度用完的提示而失败，就记作额度用完（识别的是 0.218.0 自己的原文，限流的「Too many requests」和要管理员开通的「Pay-as-you-go billing is not enabled」不算）。设置 → 账号 里「额度用完自动换号」开着时，Antumi 把 TRAE 切到另一个已登录的账号，并让这个会话接着跑；没有别的已登录账号，或手动指定了账号的会话，就停在这个账号上等重置（TRAE 不告诉重置时间，按下一次的预约重试）。已登录的账号都没有读数，没法挑额度多的，所以轮流换：先换到最久没被拦下过的那个，三个以上账号也会挨个用过来，不会只在前两个之间来回。这个先后记在内存里，重启后从头算。

## 权限与边界

| Antumi 名称（TRAE 原名） | ACP 模式 | 行为 |
| --- | --- | --- |
| 工作区编辑（Workspace Edit） | `default` | 在项目里自由修改，越出工作区的写入先询问 |
| 规划（Plan） | `plan` | 只读代码、给出计划，批准后执行 |
| 自动审查（Auto） | `auto` | 权限同工作区编辑，需要确认的操作交给 TRAE 的 AI 审查；无人值守运行用它 |
| 完全访问（Full Access） | `bypass_permissions` | 不受沙箱和审批限制，仅在 Antumi 允许全部放行时可选 |

命令是 `traecli acp serve`，权限通过会话配置设置。TRAE 第一次进入一个项目时会问是否信任这个目录，这个提问只在它的终端界面里出现，ACP 里看不到；没被信任的项目里它把所有命令都放进只读沙箱，连工作区编辑也写不了文件。所以 Antumi 启动时在命令行上把会话的工作目录标成受信任（`-c projects={"<真实路径>"={trust_level="trusted"}}`），只对这个进程生效：不写进用户的 `~/.trae/traecli.toml`，也不像设 `sandbox_mode` 那样让 TRAE 自己把目录记成受信任。额外项目通过 `additionalDirectories` 传入，不需要另外信任。项目外的写入照样被沙箱拦下，模型申请越界时再按会话模式询问。

以智能体身份运行的会话（智能体的直接会话、委派、团队的成员和队长）启动时再加 `-c features.memories=false -c memories.generate_memories=false -c memories.use_memories=false`，不读也不写 TRAE 自己在 `~/.trae` 里攒下的记忆，规则同 Claude Code 和 Codex（见 ARCHITECTURE.md「不带外部智能体自带的记忆」）；普通会话照旧。

命令审批提供 TRAE 自己的三个选项：允许一次、允许并以后不再询问同样开头的命令、拒绝并告诉它换个做法。提问是 ACP 的表单（`elicitation/create`）：每个字段一道题，选项取自字段的 `oneOf`；它附带的「Other」自由输入字段 Antumi 不显示。计划审批是 Plan 轮次结束时的权限请求（`kind: switch_mode`，正文在 `rawInput.proposed_plan`）；Plan 里只回答了问题、没写出计划时，它改发一个只带 `target_mode` 的「Start implementing」请求，Antumi 同样当作计划审批显示，否则这一轮会一直等着没人回答。批准后 TRAE 回到工作区编辑（Workspace Edit）并自动发「Implement the plan.」继续执行；Antumi 在批准的同时把模式切到工作区编辑，计划卡只提供这一执行模式。仅规划阶段可以保存或退回计划，不能批准执行。

TRAE 的规划（Plan）只是提示模型不要改动，本身不拦写操作，所以它没有只读工作模式：团队设置和启动会提前检查队长、只读成员是否支持只读模式，TRAE 可担任开发测试成员；群聊讨论使用规划，此时文件修改请求由 Antumi 拒绝。参考项目的明确文件修改请求也由 Antumi 拒绝，命令的副作用由 TRAE 自己的沙箱和权限规则控制。

会话绑定原工作目录，恢复使用 `session/load`，历史重放不会重复进入聊天。它在 ACP 里声明了 `session/fork`，没有验证过，分叉通过交接创建新会话。额外项目通过 ACP `additionalDirectories` 传入。

Antumi 的 MCP 和用户选择的 MCP 随会话传入，不改写 TRAE 配置。它自己的 MCP 服务器写在 `~/.trae/traecli.toml` 的 `[mcp_servers.*]` 里，设置 → MCP 暂不导入。暂不注入 Antumi 技能库、不使用 Antumi 托管的模型服务商，也不支持外部历史导入或额度查询（见下「多账号」）；TRAE 自己配置的技能、插件和模型照常生效。它返回每轮 token 用量和上下文占用。会话标题、翻译回复、分支名和提交说明这类小活用 `traecli exec` 一次性完成：只读沙箱、不留会话、关掉它自带的记忆，默认用它最快的 Doubao Seed Turbo（没有时用 Flash 模型），可在设置的「轻量任务用的模型」里改。

## 参考与验证

- [TRAE CLI 2.0 文档](https://docs.trae.cn/cli_about-trae-code-cli-2)，其中的 [Agent Client Protocol](https://docs.trae.cn/cli_agent-client-protocol) 和 [权限与沙箱](https://docs.trae.cn/cli_permission-and-sandbox)

`packages/core/src/agents/trae/fixtures/` 保存官方 0.217.0 CLI（macOS arm64，用安装脚本的 `offline-download` 下载并核对 SHA-256）经 Antumi 的 ACP driver 对本地模拟模型的通信记录：在独立的 `TRAE_HOME` 里用 `traecli.toml` 的 `[model_providers.*]` 把模型指到本地 OpenAI 兼容服务（Responses），不需要 TRAE 账号或网络。测试覆盖模式、命令审批的允许和拒绝、表单提问、计划审批后的模式同步、会话恢复与重放、未登录提示、CLI 检测和版本要求，以及关闭自带记忆时的启动参数。录制方式见 `trae-recordings.md`。
