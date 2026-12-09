# 手机端

> 状态：阶段一和阶段二已实现；原计划的阶段三（公共中转服务）不做，改为经用户自己服务器上的 Antumi 中转或 WireGuard（见「网络与发现」）。已在 GitHub Releases 发布正式签名的 APK（`mobile-v0.1.x`），见文末「实现状态与验证」。

手机端是 Antumi 的又一个客户端，用来离开电脑时跟进会话：看 Agent 在做什么、回答它的确认和提问、发一句话让它继续、必要时打断它。写代码、看 diff、管理 Git 和设置仍在电脑上做。

目前有 Android 版和鸿蒙原生版，都不上应用商店，在 GitHub Releases 提供安装包：Android 版是 APK，鸿蒙版是未签名的 HAP，要用自己的华为账号签名后安装（见「鸿蒙原生版」）；iOS 见「分发」。

不需要服务器：手机和电脑在同一个局域网，或者都连着用户自己的 Tailscale / ZeroTier 时可用；有自己的服务器时也可以经它转发（见「经自己服务器上的 Antumi 中转」和「经自己的服务器中转」）。Android 开着「后台连接」时，不装推送工具也能收到本地会话通知。App 关着时的提醒经手机上的 UnifiedPush 应用（如 ntfy）推给 App，或者发到一个 ntfy 这类推送地址（见「通知」）。不装这类工具、在外面直接连回电脑，不在范围内。

## 个人微信远程

在桌面端「设置 → 手机 → 连接方式 → 微信远程」，用个人微信扫码，按提示填写验证码，选择一个智能体或普通对话并确认授权。每个 core 支持一个账号。配对后，可以在「微信可用对话」授权智能体和普通对话，合计至多 12 个，微信一次操作其中一个。此入口独立于 Antumi Mobile 的设备配对，使用期间保持 core 在线。

### 连智能体

授权的是智能体本身，微信消息进它当前的常驻会话。在智能体页「常驻会话」打开「微信可用」，或在设置页的选择框里选「智能体」一组。

- 常驻会话被重开，或改了智能体的 Agent、能做的事而另开一条时，微信跟到新的那条，提示一次「常驻会话已换新」。换新期间发来的消息进新的那条。
- 常驻会话没启动或已停下时，直接发消息就会启动它，权限按智能体自己的设置（含全部放行）。打开「微信可用」时的确认框写明这一点。普通对话仍按原规则：首次启动和需要全部放行的从桌面操作。
- 定时任务、巡视发进常驻会话的运行，以及委派、看板任务交回的结果和成员的提问开始的轮次，会把最终回复发到微信，受「桌面轮次结束 / 失败」两个通知开关控制。你在桌面上发起的轮次仍只发一句状态。
- 智能体被归档或改成只在聊天平台上回答时，授权随之撤销。

### 在微信里操作

打开微信机器人私聊，发送 `/status` 开始。微信发起的轮次会回传最终文本，桌面发起的轮次按通知设置发送结束、失败和待确认提醒。

| 发送 | 操作 |
| --- | --- |
| 一条普通文字消息 | 发给绑定的对话 |
| `/status` | 查看当前动作和待确认请求，也可用来恢复收发 |
| `/sessions` | 先列授权的智能体（常驻会话），再列授权的对话，各带切换命令 |
| `/use <编号>` | 切换到指定的智能体或授权对话 |
| `/resume` | 恢复当前已停止的对话。首次启动或需要全部放行的会话从桌面操作 |
| `/stop` | 打断正在运行的轮次 |
| `/help` | 查看用法 |

### 设置微信通知

在「微信远程 → 微信通知」选择是否接收桌面轮次结束、桌面轮次失败、等待审批或回答的主动提醒。三个开关默认开启。关闭待确认提醒后，发送 `/status` 仍可查看最新的待确认请求。

`/status` 概括当前动作，例如正在运行测试、修改文件或等待确认。运行进度使用操作类别，命令参数和工具输出留在桌面。微信发起的轮次会在微信中收到最终答复或运行结果。

### 处理审批

机器人会为支持的单次文件操作（包括 Claude Code 的已存在文件操作和 Codex 修改单个已有文件）发送操作摘要、文件路径和审批码。复制提醒里的 `/approve <码>` 或 `/deny <码>`，只发送命令和实际审批码。审批码仅可用一次，发起后 5 分钟内有效。需要看完整改动或处理其他审批时，打开桌面上的绑定对话。审批码过期后，也可以直接在该对话处理仍待确认的请求。

### 回答 Agent 提问

在微信中看到单道选择题时，按照通知发送 `/answer <码> <选项编号>`。多选题用英文逗号分隔编号，例如 `/answer <码> 1,3`。回答码发起后 5 分钟内有效。多道问题、自由文本及无法安全展示的提问在桌面处理。

### 断线和换绑

设置页显示「等待微信消息」时，在机器人私聊里再发送一次 `/status`。待发结果最多保留 10 分钟。切换会清除上一个对话的待发内容、审批码和回答码，并保留桌面授予的对话权限。可在「微信可用对话」撤销授权。重启后旧审批码和回答码会失效。关闭功能可保留配对，解除配对会清除本地凭据。

core 按[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md)核对扫码账号及私聊发送者，使用独立的传输子进程。回复依赖 iLink 提供的会话上下文。发送结果无法确认时，Antumi 不自动重发。

## 信任模型

先说清楚手机能做到什么程度，后面的设计都从这里来：

- **可操作的手机和电脑一样能驱动会话。** 能发消息，就能让 Agent 在会话的权限模式内做任何事；回答请求时也和电脑上一样，可以「本会话都允许」「始终允许」，执行计划时可以选「全部放行」，也能直接改会话的权限模式。参考项目的做法相同：t3code 的手机上有完整的权限模式选择（含 Full access），审批可以「本会话允许」；orca 原样转发 Agent 的「不再询问」并补一个「始终允许」；superset 直接把终端交给手机。
- **只读的手机只能看。** 配对时由用户在电脑上选「允许查看」还是「允许查看和操作」，确认框里写明后者等于把会话的控制权交给这台手机。之后可以在设备列表里随时改。
- 手机丢了的应对办法是在电脑上撤销这台设备，见「设备撤销」；App 也可以设成打开时验证指纹或面容。
- 白名单限制的是**手机上提供哪些功能**（不开终端、文件、Git、设置、凭据），不是安全边界：可操作的手机放宽权限后，Agent 本身就能读写文件、执行命令。

## 范围

| 有 | 不做 |
|---|---|
| 会话列表（等你、在跑、最近）、读聊天记录、加载更早的消息 | 终端、文件编辑、Git |
| 回答请求（全部选项）、回答问答卡 | 内置浏览器 |
| 发文字、图片和文件，打断本轮、继续已停的会话；把聊天里的图片存到相册 | 设置、账号、服务商、MCP、插件、来源凭据 |
| 改权限模式、模型和推理强度；归档、删除独立会话 | 添加任意项目路径 |
| 在最近项目或电脑共享的文件夹里新建会话（可选 worktree、权限模式、模型和推理强度） | 结束 Agent 进程、停后台工具 |
| 任务看板：在最近项目里新建任务、开始、接受或标记完成、取消 | 不经局域网、Tailscale 或中转服务器的远程连接；内置地址、对所有人开放的公共中转 |
| App 自己的推送（UnifiedPush）和 ntfy 推送、打开时验证指纹或面容、检查更新 | |
| 电脑掉线/恢复的系统通知（默认关闭，按配对电脑单独开启；直连时由手机判断） | App 被系统结束后仍能收到直连提醒 |

Agent、任务和会话仍在电脑上跑，手机断开不影响它们。电脑休眠或关机时手机只能显示离线。

## 总体结构

```
┌──────── 手机 App ────────┐
│  React Native（Expo）     │  packages/mobile
└────────────┬─────────────┘
             │ WebSocket + Noise 加密 + 分片（局域网 / Tailscale）
┌────────────▼─────────────┐
│  gateway  core 的子进程    │  core/src/gateway.ts、gateway-main.ts
│  监听、握手、加解密、限流     │
└────────────┬─────────────┘
             │ JSON-RPC over WebSocket（127.0.0.1 + token）
             │ 每台手机一个连接，system.hello 声明设备
┌────────────▼─────────────┐
│  core                    │  core/src/mobile-service.ts、rpc-server.ts
│  设备与配对的持久化、授权裁决 │
└──────────────────────────┘
```

分工：**core 持久化设备、裁决每个请求能不能做；gateway 只管网络和加密。** 两边共用的数据结构在 `protocol/src/mobile.ts`（只依赖 zod，进主入口），Noise、分片和手机端的连接器在 `@antumi/protocol/mobile` 子入口（桌面端不加载）。

### 为什么网关是独立进程

- core 只监听 `127.0.0.1` 这条规则不变，对外的端口由网关持有。用户关掉「允许手机连接」，端口随网关进程一起消失。
- 网关解析的是来自网络的不可信数据，放在单独进程里，它出问题崩溃不会带走 core。

要说清楚的是，**这不是权限隔离**：网关和 core 以同一个系统用户运行，拿着完整的 token。网关代码一旦被攻破，就等于 core 被攻破。所以网关保持最小：不执行命令、不读写项目文件，只做转发。

用户打开开关后，core 用 `fork` 启动网关（从源码走 tsx，打包后是和 `core.mjs` 放在一起的 `gateway.mjs`，在 Electron 里加 `ELECTRON_RUN_AS_NODE`）：

- 网关的设置、设备列表、配对码都从 core 经 IPC 发来（`gateway-ipc.ts`），它自己不读数据库。IPC 断了（core 退出或崩溃）就立即退出，不留孤儿进程。
- 网关异常退出时 core 按退避重启（1、5、30 秒，之后每分钟）；端口被占用时不重试，设置页提示换端口。
- 关闭开关或改端口时 core 结束网关（SIGTERM），改端口后重新启动。

### 授权在 core 里做

网关为每台手机单开一个到 core 的本地连接，在 `system.hello` 里多带一个参数 `client: { kind: 'mobile', deviceId }`。core 查到这台设备后把连接标成手机连接（`Connection.mobile`），此后：

- `rpc-server.ts` 在任何处理函数之前按 `MOBILE_METHODS`（`protocol/src/mobile-access.ts`）和设备的权限检查方法，不通过就以 `mobile-not-allowed` 拒绝。
- 通知只发 `MOBILE_NOTIFICATIONS` 里的那些。
- 设备的权限改了，正在连着的连接立即按新权限检查；设备被撤销时，core 立即关闭它的所有连接。

连接是按设备分开的，所以 `watchChat` 这类按连接记录的状态和桌面端完全一样。

## 网络与发现

「设置 → 手机」的「连接方式」下可查看局域网、Tailscale、WireGuard、Antumi 中转和微信远程。前四个标签页共用 Antumi 手机 App 的设备配对、端口和通知设置。

- 网关监听所有网卡（`::`，不支持 IPv6 时退回 `0.0.0.0`）上的固定端口（默认 7820，可改），只接受私有地址来的连接。没有做「选择网卡」的设置：监听全部、靠地址过滤，电脑换网络时不用重新配置。
- 来源地址过滤只是减少暴露面的辅助手段，身份只认配对密钥：
  - 只接受私有地址：`10/8`、`172.16/12`、`192.168/16`、`100.64/10`、`127/8`、链路本地、IPv6 ULA；IPv4 映射的 IPv6 地址先还原再判断。
  - `100.64/10` 不等于「用户自己的 Tailscale」，经过 SNAT 或子网路由时看到的也可能是网关地址，所以按来源地址限速（每分钟 10 次失败就暂时拒绝）只防暴力尝试，不当作身份。
  - 不读取任何转发头。
- 二维码里带电脑当前的私有 IPv4 地址（Wi‑Fi / 以太网在前），以及 Tailscale 的 MagicDNS 名（`tailscale status --json`），再加上中转地址和用户填的「其他地址」。
- **其他地址**：设置 → 手机 里填的 IP 或域名（不带端口，最多 8 个，`MobileExtraHost`），用于电脑在自己网卡上看不到、由别的隧道或端口转发交到这台电脑端口的地址。
  - 和中转地址一起排在本机地址之后，放进二维码和每次的欢迎消息；地址总数上限 16，总给它们留位置。
  - 经本机转发进来的连接来源是 `127.0.0.1`，能过地址过滤，失败限速也按它合在一起算；身份照样只认配对密钥。
  - 手机把欢迎消息里的地址并进自己的列表，所以删掉的地址还会在手机上留一阵，连不上时不影响别的地址。
- **手机同时试多个地址**（`protocol/src/mobile/connector.ts` 的 `firstOpen`）：每个地址先单独试 300 毫秒，还没连上就让下一个一起试；连接失败的立刻让位给下一个。哪个 WebSocket 先打开就用哪个，其余的关掉，握手只在它上面做，所以网关不会看到同一部手机的两次握手。在外面时局域网地址连不上，不用每个都等满 5 秒。
- **没有做 mDNS。** 新版 React Native 只支持新架构，现有的 mDNS 原生库不确定能用，又没法真机验证，所以改为：每次连上时网关在欢迎消息里带上电脑当前的地址，手机更新自己保存的地址列表。只要有一个地址还连得上（MagicDNS 名一般一直能用），之后换了 IP 也能找到；全都连不上时重新扫码，同一部手机重新配对会沿用原来的设备 ID。
- 电脑休眠会断线。手机显示「电脑离线，上次在线 …」，提示可以在电脑上打开保持唤醒（已有的 `system.setAwakeMode`）。

### 经自己服务器上的 Antumi 中转

设置 → 手机 → 连接方式 里的「Antumi 中转」：用户在自己的 Linux 服务器上装一个 Antumi 中转（bridge），电脑的网关主动连过去，手机经它连回电脑。手机上不用装别的，走 TCP，不占手机的 VPN。中转只按消息转发手机连接里的 Noise 密文，没有任何一方的密钥，读不了也改不了内容，冒充不了电脑（手机核对配对时记下的公钥）。作者的中转只接受邀请：设置页给出作者的微信，用户在微信里拿到一串只给他的「地址#邀请」，整串粘贴到第 2 步；地址和邀请都不写进 App。它只是一台开了邀请模式的普通 Antumi 中转。

- **连接**（`core/src/bridge-protocol.ts`）：网关对 `/v1/computer/<id>` 保持一条控制连接；手机连 `/v1/phone/<id>`，中转在控制连接上告诉网关 `incoming` 和一个流编号，网关再开 `/v1/accept/<id>/<流>`，中转把两条连接按消息原样对接，文本和二进制都保留。网关拿到的这条连接和端口上来的手机连接一样走握手（`gateway.ts` 的 `admit`），只是不查来源地址，失败限速按 `bridge:<中转地址> <手机地址>` 分开算。
- **身份**：电脑有一把 Ed25519 密钥，只留在电脑上（`<home>/mobile/bridge.json`，0600）。中转 ID 由公钥导出（SHA-256 的前 16 字节），只出现在二维码和欢迎消息里。有密钥之前设置的电脑保留原来的随机 ID 和 32 字节的旧密钥（`secret`），文件在读取时补上密钥；新版中转从没见过这个 ID 时（回 `key-mismatch`），core 改用公钥导出的 ID 重连（`mobile-bridge.ts` 的 `takeKeyId`），手机下次连上时从欢迎消息拿到新地址。停用中转会删掉这个文件，再设置就是一台新电脑。
- **签名握手**（`bridge-link.ts`）：网关每条连接的升级请求都带 `x-antumi-bridge: 2`。新版中转在响应里带同样的头，先发一个随机数（`challenge`），网关用密钥签 `antumi-bridge/2`、拨的 `host:port`、ID、随机数和用途（`computer` 或 `accept/<流>`）后回 `hello`；签名换一条连接、换一台中转都用不了，线路上没有能重放的东西。随机数由网关自己收下，手机的连接交给网关时已经只剩手机的消息。中转经反向代理时要保留 `Host` 头。
- **准入**（`bridge-admission.ts`）：中转有三种模式，只管新电脑能不能加入；加入过的电脑之后只认公钥。
  | 模式 | 新电脑凭什么加入 | 适合 |
  | --- | --- | --- |
  | `open`（默认） | 什么都不用，第一次见到就记下，和以前一样 | 只有自己知道地址的中转 |
  | `token` | 签发方给每台电脑签的邀请（或通行证） | 给别人用的中转，每台电脑单独发、单独限速 |
  | `code` | 一个共享口令 | 自己的几台电脑，不想逐台发邀请，又不让陌生人加入 |

  邀请：签发方（见下「节点和通行证」）用自己的 Ed25519 私钥签的一串，和通行证同一种格式、不同的前缀，一种冒充不了另一种（`bridge-pass.ts`）。邀请 = `b64u(载荷).b64u(签名)`（base64url 不带填充），签名是对 `antumi-invite/1\n` 加第一段原文的 UTF-8 字节签的，64 字节、86 个字符；载荷是 `{"v":1,"id":"<12 个 A-Z a-z 0-9 - _>","name":"<名字，1 到 64 个字符>","iat":<签发秒>,"exp":<到期秒>}`，不认识的字段忽略，`v` 不是 1 就无效。整串最长 600 个字符，`exp - iat` 最多 30 天，签发时间允许 5 分钟误差。

  中转自己没有生成邀请的命令，它只能检查：签名要对得上一个**允许邀请**的签发方，`issuer add <公钥> --invites` 给这个权限，`issuer add <公钥> --no-invites` 收回而不移除签发方（通行证照常认）。这是单独的权限，因为节点为了通行证信任签发方，不该因此让凭邀请的电脑长期留下。没有允许邀请的签发方时，`token` 模式只认通行证，挑战的 `accepts` 也不带 `token`。

  邀请不绑定公钥：中转把它绑给第一台出示它的电脑，电脑以邀请里的名字加入（`list --json` 里带 `invite`，即邀请的 `id`），这个 `id` 记在 `invites.json`（0600）直到邀请到期，之后谁再出示都是 `token-invalid`，所以转给别人也用不了。中转不查名字重不重复，那是签发方的事。拒绝时：缺邀请 `token-required`；格式不对、签名不对、签发方不能邀请或已用过 `token-invalid`；只是时间不对 `token-expired`；被拒时什么都不记。`revoke-invite <id> --exp <毫秒时间戳>` 让一个还没用的邀请失效（把 `id` 记作用过，直到 `exp`，最多 30 天后）；已经有电脑凭它加入时回 `conflict`。移除签发方只断开它的通行证放进来的电脑，凭它的邀请加入的电脑留下，要断开用 `remove`。`open` 模式下有效的邀请照样用（电脑得到名字），无效的忽略；`code` 模式下给了邀请就必须有效。邀请在第 2 步跟在地址后面（`host:port#邀请`），设置页把它拆开，单独经 `mobile.setBridge` 的 `token` 交给 core，存在 `bridge.json` 里，中转接受后删掉。

  口令：`antumi-bridge code generate` 生成一个（32 个随机字节，base64url），只显示这一次，设了 `address` 时直接给出 `host:port#code.口令`；`code set <口令>` 用自己的（16 到 128 个字母、数字、`-`、`_`）；`code` 看有没有设；`code clear` 删掉（`code` 模式下拒绝）。没设口令时 `mode code` 被拒。中转不存口令本身，只在 `config.json` 存 `codeKey` = SHA-256(`antumi-bridge-code/1\n` + 口令)；电脑也不发口令，`hello` 里的 `code` 是以 `codeKey` 为密钥、对签名所签内容算的 HMAC-SHA256，带着这条连接的随机数，抄下来换一条连接就用不了。挑战（`challenge`）的 `accepts` 在 `token` 或 `code` 模式且设了口令时带 `code`，网关只在这时算证明；版本 1 的中转从来收不到它。`token` 模式设了口令时两样都认；`code` 模式下邀请也认，并给电脑起名。凭口令加入的电脑在 `list --json` 里是 `source: "code"`，没有名字，像开放模式的电脑一样半年不来就忘掉；改口令、删口令不影响已经加入的电脑，`list`、`limit`、`rename`、`remove` 照常。口令在第 2 步跟在地址后面（`host:port#code.口令`；邀请以 `{"v":1` 的 base64url 开头，不会以 `code.` 开头），经 `mobile.setBridge` 的 `code` 交给 core，存在 `bridge.json` 里，中转凭它放行后删掉。限速上 `code` 模式和开放模式一样默认不限。
- **被拒绝时**：网关按关闭码给出 `token-required`、`token-invalid`、`token-expired`、`code-required`（4413）、`code-invalid`（4414）、`removed`、`key-mismatch`、`full`、`drained`（中转快到月流量上限，暂不接新电脑）和 `wrong-secret`，设置页各有一句说明。前七种不靠重试解决，网关停下来，直到用户重新设置；其余的按退避重试。中转停机前发 `closing`，网关不算失败，1 秒后重连。
- **手机怎么找到它**：二维码和欢迎消息新增 `bridges`（完整的 `ws://` 地址），手机把它排在局域网地址后面一起试；欢迎消息带了 `bridges` 就以它为准，电脑停用中转后手机不再留着旧地址。电脑不在线或中转在排空时，中转在 WebSocket 升级前就回 404，手机马上换下一个地址。
- **中转本身**（`bridge-server.ts`、`bridge-server-main.ts`）：Node 14 以上能跑，打包成一个不依赖 zod 和 protocol 的文件，压缩后放进安装脚本（`bridge-install.ts`），服务器上除了 Node.js 不用下载别的；systemd 用临时用户运行，数据在 `/var/lib/antumi-bridge`。上限：每台电脑 8 条同时的手机连接、手机等电脑接手 10 秒、等待期间最多 8 条消息、单条消息 70KB；接收方积压超过 1MB 时暂停发送方。每个来源（IPv4 地址，IPv6 按 /64）每分钟 60 次升级，同一来源对同一台电脑每分钟 20 次手机连接，超了回 429。
- **管理命令**：安装脚本写入 `/usr/local/bin/antumi-bridge`，经本机的 Unix socket 管理运行中的中转（root 或 `antumi-bridge-admin` 组的成员可用），不开管理端口。`status`；`mode open|token|code`；`address <host:port>`（签发方写进邀请、`code generate` 写进口令串的地址，准入时不用）；`revoke-invite <id> --exp <毫秒>`；`code`、`code generate`、`code set <口令>`、`code clear`；`list` 列出名字、在线、上次在线、手机连接数、本周期流量和限额；`rename`；`remove <名字|ID>` 立刻断开它的控制连接和所有手机连接，它的 ID 和公钥都不能再回来；`limit`、`cap` 见下。加 `--json` 输出原始应答。
- **限速和月流量**（`bridge-meter.ts`）：每台电脑一个速率（它所有手机连接、上下行合计），开放模式默认不限，邀请模式默认 1Mbps，`limit <名字>|--default --rate` 可改。每台电脑还可以有月流量额度（`--monthly`），超了降到低速（默认 100kbps，`--slow`），不断开。超速时中转暂停读发送方，不丢消息。
- **整台中转的月流量**：`cap --monthly <大小> [--reset-day <日>]` 设上限和每月重置日（UTC）。用到 90% 时中转排空：控制连接上发 `drain`，不再接新的手机连接和新电脑，已有的手机连接继续到结束；设置页显示手机暂时连不进来。调高上限或进入下个周期后恢复，中转再发一次 `drain`（带 `draining: false`），设置页的提示随之消失。用量每分钟有变化才落盘一次。
- **同时在线的手机连接**：整台中转默认最多 2048 条（每条占两个连接），`cap --phones <数量>` 可改，`off` 不限。满了之后新的手机连接在握手前得到 503，手机换别的地址；已有的连接不受影响。小内存的服务器调低它：在 Linux 上实测，2048 条空闲连接比空载（约 50MB）多用约 45MB，都在持续传输时共约 300MB；要硬性限制内存，在 systemd 单元里自己加 `MemoryMax`。
- **升级和新旧互连**：在服务器上重新执行设置页复制的安装脚本就是升级，`/var/lib/antumi-bridge` 里的数据保留，原有电脑照常连接。旧版 App 连新中转：开放模式照旧，邀请模式被拒（`token-required`），口令模式也被拒（`code-required`）。新版 App 连旧中转：没看到响应头就照旧发 `secret`，邀请不会被用掉。旧版 App 登记过的电脑第一次用新版连新中转时，`hello` 里带一次 `secret`，中转把这条记录改成认公钥，之后只认公钥；邀请模式下这一步还要一个邀请，口令模式下要口令（或邀请）。
- **节点和通行证**：电脑加入的那台中转叫它的**主中转**；**节点**是另一台中转，信任某个**签发方**（issuer）的公钥；**通行证**（pass）是签发方用私钥给一台电脑的公钥签的短期凭证，带一个化名（`name`）、签发和到期时间（`bridge-pass.ts`）。节点认通行证，不用邀请，开放和邀请模式都认。通行证的有效期由签发方决定，节点最多接受 30 天。例子：自己有两台服务器 A 和 B，电脑加入 A；在 B 上信任自己的签发方，A 把 B 作为节点发给电脑，A 停机时手机还能经 B 连回来。
  - 节点上：`antumi-bridge issuer` 列出信任的签发方和它能否邀请，`issuer add <公钥> [--name 名字] [--invites|--no-invites]` 信任一个（公钥是 Ed25519 原始 32 字节的 base64url，43 个字符；最多 8 个），`issuer remove <公钥|名字>` 不再信任，并立刻断开它的通行证放进来的电脑。凭通行证来的电脑在 `list --json` 里是 `source: "pass"`，显示的名字是通行证里的化名；`remove` 照常可用，被移除的电脑带着有效的通行证也回不来。
  - 主中转上：`antumi-bridge grant <名字|ID> --pass <通行证> --exp <毫秒时间戳> --node host:port [--node …]` 把通行证和节点（最多 8 个）交给一台电脑，存在 `grants.json`，电脑在线就立刻发过去；`grant <名字|ID> --clear` 收回；`grants` 列出有授权的电脑和到期时间。主中转不读通行证，也不必信任签发方。`list --json` 给出每台电脑的公钥，签发方据此签通行证。
  - 再装一台：`antumi-bridge install-script` 打印安装脚本，里面带着这台中转正在跑的同一份程序，拿到另一台服务器上执行即可（管理接口的 `install-script` 操作返回同样的文本）。从源码直接运行的中转没有打包文件，这条命令会报 `unavailable`。
  - 电脑上（`bridge-nodes.ts`）：控制连接上收到授权（`grant`）后，网关对前 3 个节点各保持一条控制连接，ID 和密钥与主中转相同，`hello` 只带通行证，不带邀请和 `secret`。授权存在 `bridge.json`，主中转停机或电脑重启后节点照常连；节点不随主中转的连接断开。新授权的节点不变时只在已开的连接上发新通行证（`{"type":"pass"}`），不重连；节点变了就增减连接。节点回 `pass-invalid` 或 `pass-expired` 时那条连接停下，等下一次授权；回 `removed` 就一直停着，直到重新设置中转。授权到期由电脑自己判断（到期那一刻的一个定时器），主中转重启后未必会再说收回。掉线推送只经主中转。
  - 手机：二维码和欢迎消息的 `bridges` 先放节点，主中转排最后，最多 4 个：手机按顺序试，每个地址比下一个早 300 毫秒起跑，所以节点通着时手机走节点，主中转只留给控制连接，节点都连不上才接手机；授权到期或用户关掉节点后不再给。设置页第 3 步列出节点和各自的状态，开关「也使用这台中转推荐的节点」默认打开，关掉后不连任何节点（`mobile.setBridgeNodes`，手机不能调用）。
  - 节点的主人能看到：这台电脑的公钥和 ID、通行证里的化名和到期时间、电脑和手机的 IP 地址、连接时间和流量。看不到：手机和电脑之间的内容（Noise 密文）、电脑在主中转上的名字、邀请和 `secret`。
- **速度**：两端都是系统自己的 TCP，不受 wireproxy 突发丢包的影响。在 3Mbps 的服务器上实测，2MB 图片上传 5 到 7 秒、下载约 7 秒，不用整形。
- 安装脚本只在服务器没有 Node.js 时安装它；已有的 Node 不替换，低于 14 时停下来说明。

### 经自己的服务器中转

设置 → 手机 → 连接方式 里的「WireGuard」：用户自己的 Linux 服务器跑 WireGuard，在手机和电脑之间转发。电脑上不装 VPN、不要管理员权限；内容照旧是 Noise 端到端加密，服务器只经手密文，也冒充不了电脑（手机核对配对时记下的公钥）。

- **密钥**：填好服务器地址后，core 生成服务器、电脑、手机三对 WireGuard 密钥（X25519，Node 的 `crypto`），存进 `<home>/mobile/relay.json`（0600）。换服务器时密钥不变；停用时删除。
- **服务器**：设置页复制的脚本（`relay-config.ts` 的 `relayServerScript`）装 `wireguard-tools`，写 `/etc/wireguard/wg-antumi.conf`，打开 `ip_forward`，用 iptables 放行隧道内的转发，systemd 开机启动，开着 firewalld 或 ufw 时一并放行。脚本里只有服务器自己的私钥和另外两方的公钥；可以重复执行。
- **带宽整形**：用户填了服务器带宽时，隧道接口上加 htb + fq_codel，按带宽的 93% 匀速发出。云服务器的限速遇到超出的突发会成片丢包，而 wireproxy 的用户态 TCP 发送是一阵一阵的：在 3Mbps 的服务器上实测，电脑发往手机不整形只有约 35 KB/s，整形后约 315 KB/s；服务器自己的 TCP 不受影响，不整形也能跑满。
- **电脑**：手机访问打开时，core 运行 [wireproxy](https://github.com/windtf/wireproxy)（用户态的 WireGuard，不建网卡），和网关一样是 core 的子进程，意外退出后按退避重启（`mobile-relay.ts`）。它的 `TCPServerTunnel` 把隧道里发往 `10.77.0.2:<网关端口>` 的连接交给 `127.0.0.1:<网关端口>`。
  - wireproxy 不打包进安装包：第一次用时从 GitHub 下载固定版本（v1.1.3），压缩包的 SHA-256 必须和代码里记下的一致，解出的程序放进 `<home>/mobile/bin`（`wireproxy.ts`）。没有对应构建的系统显示不支持。
  - 状态来自 wireproxy 的健康端点（`-i`）里最近一次握手的时间：3 分钟内握过手算已连上（有 keepalive 时 WireGuard 每两分钟重新握手）。
- **手机**：用官方 WireGuard App 扫设置页上的配置码导入隧道。`AllowedIPs` 只有 `10.77.0.0/24`，可以一直开着；两端 MTU 都是 1280，照顾移动网络和 PPPoE。
- 服务器脚本和手机配置都带私钥，只经 `mobile.relaySetup` 交给桌面端，不放进 `mobile.status` 和 `mobile.changed`。
- 中转地址 `10.77.0.2` 自动加进手机要试的地址；手机在 App 里不用改，旧版 App 也能用，只是在外面时要先等局域网地址超时。

## 配对与加密

不用 TLS 证书：局域网 IP 拿不到受信任的证书，自签证书在手机上做证书固定又很麻烦。改为在 WebSocket 之上用 Noise 协议做双向认证和加密。

- **首次配对**：`Noise_XXpsk3_25519_ChaChaPoly_BLAKE2s`，配对码作为预共享密钥。
- **之后的连接**：`Noise_XX_25519_ChaChaPoly_BLAKE2s`，手机要求电脑的公钥和配对时记下的一致，网关要求手机的公钥在已配对设备里。
- 连接的第一条消息是明文的开场（版本、模式、配对 ID），它整体作为 prologue 绑进握手，改动了握手就失败，防止降级。
- 每次连接都重新握手，传输密钥不跨连接复用；认证失败或 nonce 用尽立即关闭连接。
- 实现（`protocol/src/mobile/noise.ts`）只做这两个模式需要的部分，底层用 noble 的 X25519、ChaCha20-Poly1305、BLAKE2s（经过审计、纯 JS，core 和 React Native 用同一份代码），并用 cacophony 的官方测试向量校验。没有找到能在 React Native 里直接用的现成 Noise 库，这是和「用成熟实现、不自己拼」的原计划不同的地方。

### 配对的状态

```
未配对 ──扫码握手成功──▶ 待确认 ──电脑上允许──▶ 已授权（只读 / 可操作）
                           │
                           └──拒绝 / 2 分钟超时 / 取消 / 换码 / 网关重启──▶ 已拒绝
```

1. 电脑在 设置 → 手机 里点「添加手机」，core 生成一次性配对码（32 字节随机数，5 分钟有效），显示二维码：地址、端口、电脑长期公钥、配对 ID 和配对码、协议版本。扫不了码时可以复制配对链接，在手机上点开（`antumi://pair?…`，App 注册了这个链接）或粘贴进去。
2. 手机生成自己的长期密钥对，用配对码做 `XXpsk3` 握手。握手里收到的电脑公钥必须等于二维码里的，否则中止。配对码不对时握手在最后一步失败，码保留给持有正确码的手机。
3. 握手成功的那一刻，网关和 core 都把配对码标为已用：同一个码只有第一个成功的握手有效，之后无论结果如何都不能再用。
4. 进入「待确认」：这个连接上只走配对状态消息，不转发任何 RPC。手机上显示一个 6 位确认码，由握手摘要（handshake hash）算出。
5. 电脑上出现确认框：设备名（仅供显示，不作为身份）、同一个 6 位确认码、「允许查看」「允许查看和操作」「拒绝」。确认结果绑定的是这次握手和手机公钥。
6. 允许后记入已配对设备，这个连接直接升级为已授权。

没有桌面端、core 跑在服务器上时，原计划用命令行配对（`antumi mobile pair`）。**这一项没有做**：现在的仓库没有面向用户的命令行入口；任何拿着 token 的 core 客户端都可以调 `mobile.*` 方法完成配对。

### 密钥和设备存放

- 已配对设备存进 core 数据库的 `mobile_devices` 表：设备 ID（由公钥算出，不接受手机自报）、显示名、平台、公钥、权限、配对时间、最后在线时间。开关、端口和推送地址存在 `mobile_settings` 表。
- 电脑的长期私钥存在 `~/.antumi/mobile/key.json`，权限 0600，和 `core.json` 同等对待。
- 手机的长期私钥和配对过的电脑存在系统安全存储里（`expo-secure-store`，Android Keystore / iOS 钥匙串，`WHEN_UNLOCKED_THIS_DEVICE_ONLY`），不随备份迁移到新手机，换手机就重新配对。

### 设备撤销

- 撤销后，core 立即关闭这台设备的所有连接，网关也断开它，此后它的握手都失败。
- 撤销**不会**撤回已经发出的消息，也不会停止正在跑的 Agent：要停就在电脑上停。
- 撤销没法擦除离线手机上的缓存；手机下次连上被拒时自己清掉。设置页的撤销确认里写明了这两点。

## 传输

Noise 的一条传输消息最多 65535 字节，而一个附件块是 512 KiB（Base64 后更大），一页聊天记录也可能很大，所以在 Noise 之上加了一层分片（`protocol/src/mobile/link.ts`）：

- 每条 RPC 帧切成不超过 60 KiB 的加密分片，每片带 1 字节结束标记和 32 位递增序号；一条帧的分片连续发送，所以不需要消息 ID。乱序、重放、伪造的分片都让连接关闭。
- 单条帧重组上限 8 MiB。网关要求每条帧在 30 秒内收齐。手机（Android 和鸿蒙）下载时，只要每个分片间隔不超过 30 秒，就会继续接收。
- 每台设备最多 2 个并发连接（第三个连上时关掉最早的）、16 个未完成请求（超出的直接回 `mobile-busy`）；全局最多 8 台设备同时在线。
- 网关按 WebSocket 的发送缓冲做背压：手机读得慢、缓冲超过 4 MiB 时暂停从 core 读取，而不是无限堆积。

聊天记录一页原本就是一整个阶段（stage），没有条目数上限。`watchChat` / `chatItems` 加了可选的 `limit`（手机用 200）：整段放不下的旧阶段留到下一页；最旧那个阶段被截断时结果带 `truncated`，它前面被截掉的部分没法再往前翻到，手机提示「更早的内容较长，请在电脑上查看」。这是分页游标以阶段为单位决定的。声明了 `chat-page-resume` 的 core 另在截断时给出 `resume`（阶段和它留下的最旧条目），`chatItems` 带上 `beforeItem` 就从那里接着往前取。桌面端打开会话只取最近 300 条，靠它补齐同一阶段更早的部分；手机仍按阶段翻页。被截断的阶段仍保留它的 `state` 条目（排在阶段最前，记着这一阶段能选的模式、模型、推理强度和排队消息）：早先它跟着被截掉，一个超过 200 条的长会话在手机上就没有选项按钮、换不了模型。

core 也按序列化后的 UTF-8 字节数限制手机收到的聊天页，给 RPC 头和分页游标留出空间。整段放不下的旧阶段留给下一页。单个阶段超限时，保留能装下的阶段状态和最近记录，并返回 `truncated`。实时条目更新可以分批发送，超限的单条记录仍可在电脑上查看。

## 手机能调用什么

| 用途 | 方法 / 通知 | 可操作 | 只读 |
|---|---|---|---|
| 读会话 | `conversations.list` `get` `watchChat` `unwatchChat` `chatItems` `messages` `search` `chatCatalog` `configuration` | ✓ | ✓ |
| 读其他 | `attachments.stat` `read`、`tasks.list`、`usage.list`、`projects.recent`、`system.environment`、`todos.list`（会话的待办，core 说 `mobile-todos` 时才有） | ✓ | ✓ |
| 查看委派 | `agentCalls.list`（不传 `read`）、`agentCalls.changed`，需 `mobile-agent-calls`；查看不消费待交回主会话的结果 | ✓ | ✓ |
| 查看智能体 | `agentProfiles.list` `work`、`agentProfiles.changed`；会话派出的任务 `taskCalls.list`（不传 `read`）、`taskCalls.changed`。需 `agent-mobile` | ✓ | ✓ |
| 智能体的常驻会话和派出的活 | `agentProfiles.openHome`（只打开已有的，没有时拒绝 `agent-home-missing`）、`agentCalls.reply`（只以用户身份回答成员或派出的任务的提问）、`taskCalls.message`（只在验收卡片上带一句话打回：任务待验收、以用户身份）。需 `agent-mobile` | ✓ | |
| 回答请求 | `conversations.respond`（全部参数，和电脑上一样） | ✓ | |
| 发消息 | `conversations.send` `cancelQueued` `sendQueued` `retryTurn`、`attachments.begin` `append` `commit` | ✓ | |
| @ 和 / | `conversations.searchFiles`（只搜这个会话自己的项目目录）、`agentCalls.targets` `squadCalls.targets`、`chatCommands.list`（需 `mobile-mentions`）；新会话通过 `mobile.draftCompletions` 查询手机可选项目里的候选（需 `mobile-draft-completions`） | ✓ | |
| 会话控制 | `conversations.interrupt`（结束本轮）、`continue`、`setOption`、`handoff`（只限独立会话）、`create`、`projects.branches`（最近项目或共享目录内的项目）、`mobile.projectFolders`（浏览共享目录）、`translate`（用会话 Agent 的小模型翻译回复，core 说 `mobile-translate` 时才有）、`stopBackground`（单独停下一项后台工作，core 说 `mobile-background` 时才有）、`todos.check`（勾掉或改回一项待办，增删改留在电脑上） | ✓ | |
| 会话管理 | `conversations.setArchived`、`delete`（任务会话仍由任务管理） | ✓ | |
| 任务 | `tasks.create`（只能用最近项目）、`start`、`resumeChat`（core 声明 `mobile-task-chat-resume` 时）、`move`（只到完成）、`cancel` | ✓ | |
| 推送 | `mobile.pushKey` `mobile.setPush`（只能由手机调用，登记它自己的推送地址） | ✓ | ✓ |
| 通知 | `conversations.changed` `deleted` `chatItems` `chatDelta`、`tasks.changed` `deleted`、`usage.changed`、`todos.changed`、`agentCalls.changed`、`agentProfiles.changed`、`taskCalls.changed` | ✓ | ✓ |

说明：

- Android 会话列表长按或左滑打开归档、删除菜单；仅在可操作且 core 声明 `mobile-conversation-actions` 时提供。正在工作的会话等本轮结束才能归档，删除前确认并提示会同时删除委派、停止 Agent，项目文件和 worktree 保留。任务会话、委派成员、小队和群聊成员不提供此菜单。归档的会话可在电脑端恢复。

- 回答请求的选项照着请求里给出的画（`choices`，没有时按 `decisions`），执行计划时可以选它给出的权限模式（`runModes`）。问答卡按电脑上的方式回答（`allow` 加 `answers`）。
- 在电脑的「设置 → 手机 → 手机可选项目目录」选择一个文件夹后，可操作的 Android 手机可以从「新建会话 → 项目 → 选择其他文件夹」浏览该目录，选中它或其子目录作为主项目。取消共享后，已用过的项目仍可从最近项目中选择。
- 手机新建会话和查询分支时，core 检查每个项目是最近项目，或真实路径位于当前共享目录内；新建会话不能带 `helperOf` 和 `profileId`。
- 智能体在手机上只能看和用，不能设：建、改、归档智能体，它的权限、工作方式、巡视和记忆，开或重开常驻会话，以智能体的身份新建会话，派委派、团队和任务，都只在电脑上。`openHome` 在电脑上没有常驻会话时会新建一条，手机连接调它只返回已有的那条（core 按连接判断），所以手机不会多出一条会话。手机回答提问时 core 不接受 `by: 'caller'`，打回任务时只接受 `by: 'user'`、任务待验收的那一种，手机不能冒充调用者的 Agent，也不能给在跑的任务追加要求。手机调用 `projects.branches` 判断项目是不是 Git 仓库，不是就不提供 worktree（和桌面端一样）；电脑答不了时照旧提供。
- 新建会话、任务和移交的 Agent 列表共用加载与重试逻辑。环境清单里的未知 Agent 检查和安装建议会被跳过，已认识的 Agent 仍严格校验；加载失败不等同于没有可用 Agent，协议校验失败显示简短的兼容提示。
- 新建会话页的模型和推理强度来自 `conversations.chatCatalog`，能选的权限模式和默认模式用 protocol 的 `startModes`、`defaultStartMode`，和电脑上的新会话一样；没选的模型和推理强度不传，由 Agent 用自己的默认。项目放在弹出的列表里选，最近项目再多也不会把发送按钮挤到下面；可以选多个，先选的是主项目（Agent 的工作目录），其他作为附加目录。开 worktree 时 core 给每个项目各建一个，所以选中的都是 Git 仓库才提供。新建任务同样可以选多个仓库，第一个是主仓库。
- 「停下」按钮对应 `interrupt`，只结束本轮。
- Android 会话里，正在执行的回合支持插话时，输入框和排队消息上有「立刻插入」。普通发送仍会排到回合结束。
- 手机新建任务同样只能用最近项目，也不能带 `squadId`（小队连同它用的 Agent 配置都在电脑上设）。开始任务和电脑上从任务详情点开始一样：用任务保存的权限模式，没有就是规划，依赖的任务还没验收时也是规划（`mobile/src/task-start.ts`）；按钮文字也一样（开始规划、开始分析、直接执行）。开始后直接打开任务的会话，规划结果作为确认请求出现在那里。手动改状态只有到完成这一种（`manualMoves`），取消对应 `tasks.cancel`，重新打开、重做、删除留在电脑上。
- 已有任务会话由 `tasks.resumeChat` 按任务状态和依赖恢复，再发消息。Android 连接不支持恢复的 core 时会保留草稿并提示从电脑任务页继续。任务回合的 `retryTurn` 也经过相同的任务规则，手机需要等 core 声明 `task-turn-retry` 才能调用。
- 手机不调 `system.hello`：网关替它做，握手后把服务端版本、能力列表、电脑的主目录和当前地址放进欢迎消息。

测试里检查了白名单里每个方法和通知都真实存在，只读设备调写方法被拒绝，名单外的方法和通知到不了手机（`mobile-access.test.ts`、`mobile-link.test.ts`）。

## 断线恢复与冲突

不做断点续传，**重连就全量刷新**：

- 聊天页发送时立即清空草稿并显示本地消息与发送状态；按会话顺序提交，收到送达回执或排队记录后合并为服务端记录。发送未确认时保留原文、图片和文件，可恢复到输入框，不覆盖正在写的新内容；本地发送记录仅在本次应用运行期间保留。运行中的新消息进入队列，在输入框上方显示，可逐条取消，失败回合暂停的消息可继续发送。
- 重连后重新拉会话列表和任务，对正在看的会话重新 `watchChat` 拿权威快照。离线时缓存的会话和请求卡片照常显示，但回答、发送都会提示离线。
- 合并聊天条目用 `(stageId, itemId)`，`replaceStage` 时整段替换；这部分从桌面端 `chat-state.ts` 抽到了 `protocol/src/chat-merge.ts`，两端共用。
- `send` 带 `ref`，重试时不会重复发。重连时提交的普通发送会先等当前电脑连上。插话只使用提交时的连接。其他写操作在断线中结果不明时不自动重发。
- 图片和文件的上传都绑定在连接上。从系统选择器返回时若正在重连，会等同一台电脑连上再上传。聊天图片在重连后会重新加载，失败时也可点按重试。
- 输入框的 ＋ 可以选照片或任意文件。文件经 `attachments.begin` / `append` / `commitFile` 存到电脑的 `~/.antumi/attachments/pasted/<会话>/uploads/`，发送时以文件引用随消息放进 Agent 的提示词；聊天和草稿里显示文件名与大小，不把电脑路径画成正文。
- 重连按 1、2、5、10、30 秒退避。回到前台立即重连，Android 已启动后台连接时也会在后台退避，并在默认网络变化后检查现有链路。手动断开与撤销都会暂停对应电脑的自动重连，手动断开的电脑可主动重连，撤销的电脑需要重新配对。

### Android 后台连接

在手机设置里开启「后台连接」，可从当前电脑的设置查看运行状态。首次配对成功或重新打开 App 时，待 Activity 进入前台后按已保存的设置启动。可见的 Activity 请求启动 `connectedDevice` 前台服务，使用固定编号的低优先级系统状态通知，点开回到 Antumi。服务声明 `FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_CONNECTED_DEVICE` 和普通权限 `CHANGE_NETWORK_STATE`，后者满足 Android 对该服务类型的网络权限前置条件。`ACCESS_NETWORK_STATE` 用于监听当前默认网络，局域网和已有的中转地址照常参与连接。[Android 前台服务类型](https://developer.android.com/develop/background-work/services/fgs/service-types)

服务用原生计时事件驱动同一个 React Native 运行时里的连接控制器。地址竞速、Noise 握手超时、退避和探活都可在 Activity 暂停后运行。网络变化时用现有只读 RPC 探测加密链路，超时后重连并刷新会话、任务和正在看的聊天。关闭后台连接时停止服务，App 已在后台时同时关闭链路。Android 系统或厂商省电策略会推迟计时或限制网络，深度休眠、进程被杀和系统强制停止期间连接无法保证。滑掉最近任务时关闭服务，系统重启进程时也不会自动拉起它。若系统拒绝启动，可回到 App 前台后在设置中点「启动后台连接」。iOS 继续使用前台重连。[Android Doze 与 App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby)

参考了 SmsForwarder 的启动与停止入口、固定状态通知编号、独立渠道和点回应用的模式，Antumi 的服务与通知代码是独立实现。[SmsForwarder 上游（BSD 2-Clause）](https://github.com/pppscn/SmsForwarder/tree/a142f9270624e96b15ecfae53035581354fb6434)

多个设备回答同一个请求时，core 是最终裁决者：第一份有效回答生效，后到的收到 `chat-request-gone`，手机提示「这个请求已在其他设备处理」并重新拉取这段聊天。各种 Agent 下的并发回答还没有逐一验证。

## 版本兼容

手机 App 的旧版本会长时间存在，所以手机和网关之间有单独的 `MOBILE_PROTOCOL_VERSION`（现在是 1），只加可选字段，破坏性改动才升版本；配对码和开场消息都带这个版本。

- 网关作为 core 的客户端照常用 `PROTOCOL_VERSION`，它和 core 总是同一个版本一起发布。
- 手机端用的是 `@antumi/protocol/mobile` 的 `connectMobile`（握手、分片、欢迎消息），复用 `createRpcClient` 和 schema，不用桌面端的 `connectRpc`。
- 移交：聊天页的选项面板最上面是当前 Agent，点开是移交页（`HandoffScreen`），选电脑上其他可用的 Agent、它起步的权限模式、模型和推理强度，写补充说明后调 `conversations.handoff`。权限模式默认沿用会话当前的（新 Agent 没有时用它的默认），没选的模型和推理强度传 `null`，回到 Agent 的默认，和页面上显示的一致。会话在服务商上时，模型列表按这个服务商取，服务商不支持该 Agent 时取 Agent 自己的。Agent 还在工作时先确认，再带 `stopRunning` 停下它。任务的聊天、智能体会话、群聊成员、小助手、小队成员和归档的会话不提供移交，和电脑上一致。电脑的 core 要带 `mobile-handoff` 功能，旧电脑上不显示入口。
- `ChatItemList` 会丢弃不认识的聊天条目，所以 `connectMobile` 在解析之前把它们换成一条提示（「这条内容请在电脑上查看」），新版 core 多了一种条目时，旧手机上那段对话不会无声地少一块。

## 手机 App

- React Native 0.88 + Expo 58（和桌面端同为 React 19.3.0），复用 `packages/protocol` 的 schema、聊天合并和提醒规则。桌面端的界面组件依赖 DOM，手机界面另写。
- Noise 是纯 JS，不需要原生模块；相机、安全存储、指纹、选图用 Expo 的模块。因为用了 `expo-build-properties` 等配置插件，要用 development build（`expo prebuild` / `expo run:android`），不能用 Expo Go。
- Hermes 可能缺的 `crypto.getRandomValues` 和 `TextDecoder` 由 `src/polyfills.ts` 补上（UTF-8 解码器有对照测试）。Noise 的 nonce 计数用普通数字而不是 BigInt 的 `DataView` 方法，避免依赖 Hermes 对它们的支持。
- 页面：电脑列表 → 扫码配对 → 会话列表（等你、在跑、最近）→ 聊天页（消息、折叠的工具调用和思考、请求卡片、图片、选项）；另有新建会话、任务看板（任务详情、新建任务）、设置。
- Android 会话列表可切换「按状态／按项目」。项目视图沿用桌面侧栏的主项目归属（含导入 worktree 的原项目）、名称排序和置顶规则；同名目录显示完整路径，「无项目」放在末尾。组内可选最近活动、创建时间或标题排序，视图、排序和折叠状态按配对电脑保存在本机。
- 两种会话列表视图均可按标题、项目名称和聊天正文搜索，正文命中显示片段。查询复用 `conversations.search`，结果只显示当前电脑列表可见的会话（含「等你」中的委派子会话，以及等待审批或回答的团队和群聊成员），配对只读权限也能使用。输入停止 200ms 后查询正文，过期回复按查询及连接丢弃；搜索时临时展开项目，清空后保留原视图、排序和折叠状态。
- Android 会话列表默认隐藏没有待处理请求的团队成员、群聊成员以及锁定的聊天平台会话（智能体「放开」的聊天平台会话与桌面端一致，正常列出）。团队或群聊成员等待审批或回答时，会保留在「等你」中；当 core 声明 `waiting-members` 时，重连和刷新快照通过 `conversations.list` 的 `includeWaitingMembers` 一并拉回这些待处理成员，处理完成后自动退回隐藏。
- Android 会话列表按定时任务归拢历次运行。点任务可查看按时间排列的状态、结果和对应会话，续跑模式可直接打开专用会话。支持该能力的电脑提供只读的定时任务摘要及分批运行记录，旧电脑的运行会话仍在会话列表中。电脑声明 `mobile-routine-run` 时，可操作的手机还能「立即运行一次」（`routines.runNow`），和电脑上一样：暂停的规则也能手动启动，上一轮还在运行或等你处理时由 core 拒绝并提示；请求未返回时按钮不会重复发送。以智能体身份、发进常驻会话的规则，智能体还没有常驻会话时这一次运行会新开一条，和电脑上按时触发一样。
- 委派进度：电脑声明 `mobile-agent-calls` 时，Android 主会话右上角可打开「委派」，列表显示成员名称、任务摘要及状态，点成员直接进入已启动的子会话查看实时输出和工具执行，「详情」面板可阅读完整任务和结果。名单先订阅更新再读快照，重连后重新读取。只读手机也能查看，确认和答复仍要求可操作权限。
- 委派出去的子会话：会话列表连同它们一起拉（`includeDelegates`），但只在它等你确认或回答时列进「等你」，卡片上写由哪个会话委派。发起委派的会话的聊天页在输入框上方就地回答它们（`components/handed-out.tsx`）：等你的第一个成员或派出的任务（电脑声明 `agent-mobile` 时，按 `taskCalls.list` 找到任务的会话）直接显示它自己会话里的确认卡或问答卡，答案经 `conversations.respond` 发给那条会话；另外几个各一行，点一下换到它；「打开会话」才进子会话。子会话这时被临时 `watchChat`，离开就取消。子会话由发起方驱动，和电脑上一样不显示输入框和选项，只给一个回到发起方的链接。
- 派出的活回到发起方（`agent-mobile`）：成员或任务问发起方的问题（`agent-question:` 消息）显示成一行「收到委派成员的提问」，展开是谁问了什么；还没人答的那个可以替发起方回答（选项或自己写，`agentCalls.reply`，core 只认用户身份）。交回的结果和电脑上一样是一行「收到委派结果」，任务的结果写「待验收」。任务到了待验收，输入框上方出现验收卡片：「接受」就是把任务移到完成（`tasks.move`，按任务自己的规则），「打回」写一句话发给任务的会话（`taskCalls.message`，`by: 'user'`）。规则和电脑共用 protocol 的 `taskCallsWaitingOnUser`、`taskCallsToReview`、`deliveredQuestions`，手机这一层在 `src/handed-out.ts`。
- 智能体（`agent-mobile`）：会话列表右上角的机器人图标打开「智能体」，列出电脑上自己用的智能体（不含归档的和只接聊天平台的），点进去是它的常驻会话和「工作」。常驻会话在手机会话列表里就直接打开；没有就提示到电脑上的智能体页打开，手机不新建（core 对手机连接的 `openHome` 只返回已有的）。「工作」和电脑上智能体页的「工作」「定时任务」一样分组（任务、聊天平台上的对话、进行中的委派、定时任务最近的运行、已完成的任务），只读，点一行打开对应的任务或会话，任务有变化时重新读。权限、工作方式、巡视、记忆和新建智能体会话都只在电脑上。这样只和常驻会话说话就能把一件代码活从提出到验收办完：派出的任务要确认的、问的、交回待验收的，都在常驻会话里处理。
- 额度：连上后读一次 `usage.list`（四种窗口都要），之后跟 `usage.changed` 更新；电脑没给手机这个权限时就不显示。会话列表在「已连接」下给每个 Agent 一个标签（最紧的窗口，判断用 protocol 的 `quotaVerdict`），点开是各窗口的明细；电脑列表下面是当前电脑的明细卡片；新会话页在选中的 Agent（按所选模型）用满时提示何时重置。没登录、还没读到的 Agent 不显示。文字在 `src/quota-text.ts`。
- 聊天页照电脑上的样子显示消息流：工具调用用电脑上的名字（命令、编辑、MCP 服务 · 工具、Antumi 自己的工具），连续的几次调用合成一行（「读取 3 个文件，运行 2 个命令」），改了文件的调用显示 +/− 和 diff，子 Agent 显示类型、用量、指令和结果，命令显示非零退出码和后台状态；用户消息里的引用显示成卡片，移交和切换分支的附注去掉；上下文压缩显示成分隔线，可重试的通知带重试按钮，额度用完说明何时恢复，每个回合结束显示用时和 tokens。这些判断和电脑共用 protocol 里的 `tool-calls.ts`、`chat-quotes.ts`、`delegation-delivery.ts`，文字在手机端自己的 `tool-labels.ts`、`chat-text.ts`。
- 最近打开的 5 个会话（各最近 100 条）缓存在 App 沙盒，离线时可以翻看；取消配对或被撤销时清掉。
- 聊天里的图片（含 `show_preview` 的预览图）点开看大图时，右上角可以存到手机相册（`src/photo-saving.ts`，经 expo-media-library 写进 MediaStore 的 Pictures）。Android 10 及以上不用权限；更早的系统和 iOS 第一次保存时请求只写权限。不申请读相册的权限：prebuild 会自动套用它的配置插件，加上 `READ_MEDIA_*`，这几项和库自带的 `READ_MEDIA_VISUAL_USER_SELECTED` 都在 app.json 的 `blockedPermissions` 里屏蔽。
- 聊天页没发出的文字、已上传的图片和文件按会话留在内存里，离开再回来还在；App 被系统结束、换一台电脑、取消配对时清掉。图片和文件在电脑上已经存好，草稿只记它们的 ID 或路径。
- 外观是手机自己的一套，不跟 `DESIGN.md`：令牌（颜色、圆角、间距、字号，分浅色和深色）都在 `src/theme.ts`，基础组件（`Screen`、`ListGroup`、`ListRow`、`Button`、`IconButton`、`AgentAvatar`）在 `src/components/ui.tsx`，新页面从这里取。做法参照 t3code、orca 等项目的手机端：大标题、圆角分组列表、右侧气泡的用户消息、工具调用压成一行、等确认的请求固定在输入框上方。
- 图标用 `lucide-react-native`，Agent 的标志从桌面端的图标转成 `src/components/agent-mark.tsx`；Markdown 用 `marked` 分词后画成原生文字（`src/components/markdown.tsx`），不用 WebView。
- 键盘：Android 15 起应用全屏绘制，系统不再为键盘缩小窗口，React Native 自带的 `KeyboardAvoidingView` 算不准。所以用 `react-native-keyboard-controller`：表单页用 `KeyboardAwareScrollView`，聊天页用它的 `KeyboardAvoidingView`。
- 界面文字有中文和英文，按手机语言选择。

### 平台限制

- **Android**：`app.json` 里用 `expo-build-properties` 打开了 `usesCleartextTraffic`，允许明文 `ws://`（内容已在应用层加密）；它作用于整个 App，而不只是局域网地址。较新的系统版本对访问局域网增加了运行时权限，要按目标 SDK 的官方说明核实。
- **iOS**：`app.json` 写好了本地网络、相机、面容的用途说明，ATS 用 `NSAllowsArbitraryLoads` 放开明文 `ws://`（同 Android，作用于整个 App；局域网之外还有 Tailscale 的 `*.ts.net` 和自建中转的域名，`NSAllowsLocalNetworking` 不够）。本地网络要用户允许，拒绝后连不上局域网地址，所以配对失败和电脑离线时多一行提示和「打开系统设置」。进入后台后连接能维持多久由系统决定，回到前台先用只读 RPC 探一次链路，不通就重连。
- 真机验证清单：拒绝和恢复本地网络授权、Wi‑Fi 与蜂窝切换、和其他 VPN 同时开着、电脑换 IP、电脑休眠唤醒。

## 鸿蒙原生版

`packages/harmony` 是 HarmonyOS NEXT 上的原生 App（ArkTS，stage 模型，API 26）。纯血鸿蒙不能装 APK（要经卓易通这类兼容层），所以另写了一个。它连同一个网关、走同一套配对和授权，电脑上把它当成又一部手机。

- **功能**：配对（扫码或粘贴配对链接）、会话列表、聊天、回答请求、发文字和图片、新建会话和移交、任务看板、额度、多台电脑、App 锁和离线缓存；另有和桌面端一样的配色、深浅色、自定义背景、Markdown 主题和回复翻译。界面照 Android 版的组件和桌面端的 `DESIGN.md` 画，颜色取所选配色。
- **@ 和 /**：输入 `@` 列出这个会话能叫的智能体和团队，以及它项目里名字对得上的文件和文件夹（`conversations.searchFiles`，手机不能用可搜任意目录的 `projects.searchFiles`）；开头输入 `/` 列出你自己的命令、Agent 自带的命令和技能。Codex 还支持在正文中连续插入多个技能。新建会话时按所选项目、Agent 和服务商查询首条消息可用的候选；已有会话使用本阶段上报的命令。点一项就把它按 Agent 读得懂的写法放进输入框：能直接读 `@path` 的 Agent（Claude Code、Gemini）写 `@路径`，其余写路径本身；团队写成 `antumi://squad/<id>` 链接；你自己的命令发出时展开成它的提示词，要参数的先只放名字。手机的输入框是纯文本，不像电脑那样显示成小标签。规则照电脑端 `chat-mentions.ts` / `chat-commands.ts`，在 `model/mentions.ts`。
- **立刻插入**：Agent 正在工作、而且能接收插话（阶段的 `steerable`，如 Claude Code）时，输入框里有字就在发送键旁多一个「立刻插入」，用 `conversations.send` 的 `steer` 直接交给正在进行的这一轮；排队中的消息也可以「立刻插入」（`sendQueued` 带 `now`）。不能插话的 Agent 照旧排到回合结束后发送，和电脑端一样。
- **动效**：照 `DESIGN.md`，只给进行中和等你处理的：在跑的 Agent 头像外一圈运行色缓慢呼吸，列表里等你确认或回答的卡片底色缓慢呼吸；新出现的行和卡片、确认和提问卡片用弹簧轻轻升起，按钮按下有回弹，清单里打勾的那一步跳一下。动效集中在 `common/Motion.ets`；系统打开「减少动画」（辅助功能）时全部停下，状态仍由颜色和文字表达。贴了自定义背景时，聊天输入框用系统的模糊材质（`backgroundBlurStyle`），透出背后的画面。
- **桌面角标**：App 图标上的数字是等你确认或回答的会话数，就是列表第一段的条数。App 开着时手机自己按列表更新（`platform/Badge.ets`，`notificationManager.setBadgeNumber`，不用权限），只在连上电脑时更新，离线缓存可能是旧的；App 关着时，电脑每发一条华为推送都带上当前数（见「鸿蒙推送」）。两边按同一规则数：protocol 的 `waitingCount` 和手机 `model/conversation.ts` 的 `waitingCount`，测试里核对两者一致。
- **代码**：ArkTS 编译器不打包 npm 代码，所以 Noise 和它用的 BLAKE2s、ChaCha20-Poly1305、X25519 用 ArkTS 接受的普通 TypeScript 重写（`entry/src/main/ets/link/`），配对、会话、聊天合并等逻辑也在普通 `.ts` 里（`session/`、`model/`）。这些文件在 Node 里由 `packages/harmony/test` 测：对 RFC 和 cacophony 测试向量、和 @noble 逐字节对照、和 protocol 的 Noise 互相握手，会话对着真的网关和 core 跑。界面（`.ets`）只在手机上验证。根目录的 `pnpm typecheck` 和 `pnpm test` 包含这些。
- **华为的 Kit**：扫码（Scan Kit）和推送（Push Kit）在手机上有，开放的 SDK 里没有，所以运行时按名字加载（`platform/HmsKits.ets`），类型手写；手机上没有时，配对页只给粘贴链接。
- **构建**：用 HarmonyOS 命令行工具里的 hvigor 在 `packages/harmony` 里跑 `assembleHap -p product=default`，SDK 的位置写在 `local.properties` 的 `sdk.dir`（git 忽略）。打出的是未签名的 HAP，发布步骤见 `docs/RELEASING.md` 的「鸿蒙手机端」。
- **分发**：鸿蒙手机的普通用户只能从华为应用市场装 App，从外面拿到的包要手机开着开发者模式、并且是给这部手机签过名的才装得上（华为文档 bm 工具的错误码 9568401）。所以 Releases 里放的是**未签名**的 HAP（`Antumi-X.Y.Z-harmony-unsigned.hap`），用户用自己的华为开发者账号（要实名认证）签名后装到自己的手机上。最省事的是「小白调试助手」这类第三方工具（likuai2010/auto-installer，免费，不开源，要登录华为账号）：选中 HAP，它申请调试证书和 profile、签名并安装。用 DevEco Studio 或 SDK 里的 `hap-sign-tool` 手动签也可以。调试签名的包只能装在 profile 里登记过的手机上（每个 profile 最多 100 台），手机要一直开着开发者模式。调试证书和 profile 都会过期：2026-11 用 DevEco 自动签名（勾「Support HarmonyOS」）拿到的证书和 profile 都是 14 天，账号还没实名认证；有文章说实名认证后是 180 天，没核实。过期后 App 打不开，用同一个账号重签再装，配对和设置都在。
- **推送要自己登记**：推送令牌只发给在 AppGallery Connect 登记过、开了推送服务的 App，电脑也要用同一个项目的服务账号才发得出去（见「鸿蒙推送（Push Kit）」）。下载的包没有客户端 ID，装上后其余功能照常，App 关着时收不到提醒。要推送就自己构建：在自己的 AGC 里建 App、开推送服务，在 `packages/harmony/agc.local.json`（git 忽略）里写 `{ "bundleName": "…", "clientId": "…" }`（`clientId` 是该 App 的 OAuth 客户端 ID），`hvigorfile.ts` 构建时把它们写进 app.json 和 module.json，再用这个包名的 profile 签名。不写时包名是 `app.antumi.harmony`，不关联任何人的 AGC 应用：用不关联 AGC 应用的调试 profile 就能给它签名（`verify-app` 通过），谁都能用自己的账号签，但它也拿不到推送令牌。
- **限制**：App 离开前台后很快被系统冻结，连接和本地通知都停，App 关着时只靠电脑经华为推送；华为不允许 App 为此保活。界面文字只有中文；没有检查更新，新版本要到 Releases 下载、重新签名安装。
- **智能体和派出的活没有跟上 Android 版**：没有「委派」页（`agentCalls.list`），委派的子会话等你时要点进子会话回答；没有「智能体」列表、常驻会话入口和「工作」（`agent-mobile`）；发起方会话里不能就地回答成员或派出任务的确认和提问，没有验收卡片（接受、打回），成员问发起方的 `agent-question:` 消息和委派结果消息都显示成原文。它的会话和聊天逻辑是 ArkTS 下单独写的一份（`session/`、`model/`），和 Android 版不共用代码，要补就在那里照 `packages/mobile` 的做法另写。
- **验证**：`packages/harmony/test` 的 70 个测试。HarmonyOS 7（API 26）真机上装调试证书签名的包：配对、会话列表、读聊天、翻译回复，经华为推送收到提醒、点开进入那个会话。没在真机上试过：在手机上新建会话或任务、移交、App 锁、第二台电脑、背景图片。

## 代码组织

- 手机端在 `packages/mobile`，是 pnpm workspace 的正式成员。根目录的 `pnpm typecheck` 包含它；`pnpm test` 跑它不依赖 React Native 的纯逻辑测试。
- 它直接依赖 `@antumi/protocol`（主入口和 `/mobile` 子入口），不引用 `/node`。加一个手机要用的接口，在同一个提交里改 protocol、core 和手机端，并把方法加进 `MOBILE_METHODS`。
- 用 Metro 打 JS 包（`expo export --platform android`）在 pnpm 的结构下能直接通过，不需要额外的 `metro.config.js`。
- 打 APK 不进日常验证，见 `docs/RELEASING.md` 的「Android 手机端」。
- 安装体积：React Native 和 Expo 让 `pnpm install` 多装几百 MB。如果拖慢了桌面端的开发，改成 orca 的做法（`packages/mobile` 自己的 workspace 和 lockfile），并在根目录的 `typecheck` 里显式加上手机端。

## 分发

不上应用商店。

**Android：GitHub Releases 提供 APK**
- 本地用 Gradle 打签名的 APK（没有用 EAS Build），标签 `mobile-vX.Y.Z`，步骤见 `docs/RELEASING.md`。
- 签名密钥只有一把，离线备份，永远不换：换了密钥，已安装的用户只能卸载重装，本地缓存和配对都会丢。
- 每种架构一个 APK（`arm64-v8a`、`armeabi-v7a`），每部手机只下载自己那一份。App 的「检查更新」读 GitHub Releases，找到更新的 `mobile-v*` 版本后，按手机支持的架构（`Device.supportedCpuArchitectures`，手机最合适的排在前面）挑对应的 APK（`src/release-apk.ts`）。打开 App 时也会在后台查一次，一天最多一次（GitHub 不登录每个地址每小时 60 次）。找到新版本就在电脑列表和会话列表顶部显示横幅，关掉后这个版本不再提示。检查时间、找到的版本和关掉的版本存在安全存储里（`update-check`）。
- 「立即更新」把 APK 下载到 App 的缓存，显示进度，支持取消和重试，也可点「在浏览器下载」。下载完成会打开 Android 安装界面。首次安装时，系统可能要求允许 Antumi 安装未知应用，安装会由用户在系统界面确认。发布包使用同一个包名和签名覆盖安装，原有配对和设置随 App 数据保留。
- 安装说明要配图：允许「安装未知来源应用」，以及小米、华为、OPPO 等系统和 Play Protect 的风险提示怎么处理。
- Google 宣布过要求商店外安装的应用也来自经过身份验证的开发者，分地区逐步执行。发布前要确认当时的政策，必要时注册开发者身份（不需要上架）。

**iOS：只能从源码自己装**

苹果不允许安装任意安装包，Releases 里没有 iOS 版。有 Mac 和 Xcode 的可以在 `packages/mobile` 里跑 `pnpm prebuild:ios` 生成原生工程（不进仓库），再用 `pnpm ios --device` 或 Xcode 装到自己的 iPhone，用免费的 Apple ID 签名也行（7 天后要重装）。Bundle ID 是 `app.antumi.mobile`。iOS 上没有「检查更新」，新版本要重新构建安装；推送、后台连接和本地通知都只有 Android 有。

不上架时唯一面向普通用户的办法是 TestFlight 公开链接，需要苹果开发者账号（每年 99 美元）和测试版审核，目前没有账号。以后两条路：

- **网页版**：网关顺带提供一个网页客户端。局域网 IP 拿不到正式证书，非 HTTPS 页面不能调用摄像头扫码、不能收 Web 推送，所以配对改为粘贴配对链接；配合 Tailscale Serve 时有正式 HTTPS。网页版走同一个网关、同一套授权。**还没有做。**
- **注册开发者账号后**：用同一份 React Native 代码打 iOS 包，走 TestFlight。

## 通知

在桌面的「设置 → 服务商」开启 New API 额度监控后，电脑每五分钟查询一次。阈值用站点原始额度单位填写，Key 余量与账户余额分别比较。无限 Key 也可查看站点允许读取的账户余额。手机的额度卡片显示这两项及查询状态，通知沿用下方的额度提醒开关。

Android 的「设置 → 额度提醒」可单独开启。电脑按 Agent 账号和额度窗口比较新读数，达到 80%、耗尽或恢复时提醒。开启后台连接可在本机接收，配置 UnifiedPush 后关闭 App 也可接收。同一变化只显示一次，点通知可查看该账号的额度。

Android 的「会话通知」默认关闭，可在手机设置里单独开启。Android 13 及以上在开启时请求通知权限，拒绝后可从设置打开系统权限页。会话通知和前台服务状态通知使用各自的渠道。拒绝通知权限时前台服务仍可运行，其状态可能只出现在系统的「活动应用」里。[Android 通知权限](https://developer.android.com/develop/ui/views/notifications/notification-permission)

连着电脑时，手机拿收到的每次会话变化和自己手里的上一份比，按桌面端和推送共用的 `conversationAlert` 判断提醒什么（等你确认、本轮结束、本轮结束并留了问题、Agent 意外退出），不另立规则，也不需要电脑升级。上一份只认这条连接拿到会话列表之后的：缓存可能是几小时前的，拿它比会误报；列表到手前的变化和离线时错过的都不补。这台电脑的「App 推送」开着时本地通知让给推送，避免一件事提醒两次；正在看的那个会话也不提醒，和推送一致。

通知标题是会话标题，正文是提醒种类，锁屏采用私密可见性。点按通知只打开 App 内的会话，等待应用启动及生物识别解锁，再通过当前配对的加密连接确认会话仍可访问。关闭通知、断开或撤销会清理相应提醒及待打开的通知目标。

- App 处于前台时，会话列表和聊天页实时更新。App 关着时靠推送：手机自己的推送（下面的「App 推送」），或电脑上填的推送地址。
- 「该提醒什么」的规则抽成了 `protocol/src/conversation-alerts.ts` 的 `conversationAlert`（等你确认、本轮结束、本轮结束并留了问题、Agent 意外退出），桌面端的 `noticesBetween` 改为调用它，文案由各端自己写。例程、额度等提醒仍在桌面端。
- 推送由 core 的 `MobileService` 判断，而不是原计划的网关：core 本来就一直在线、本来就收到每次会话变化，放在网关里还得多开一个订阅连接。core 启动时先把已经在等的请求补发一次，按「会话 + 提醒种类 + 请求 ID」去重，同一条 30 秒内不重复。
- 推送地址填 ntfy 主题地址（设置 → 手机 → 推送），core 用 HTTP POST 发一句话（如「有会话在等你确认或回答」），不带会话标题、代码或对话内容：公共 ntfy 服务器看得到推送的内容。Bark 等其他服务只要接受同样的 POST 也能用，没有单独适配。
- 推送地址的推送带 ntfy 的 `Click` 头，点开就是 `antumi://chat?c=<电脑公钥>&id=<会话 ID>`（`protocol/src/mobile.ts` 的 `encodeChatLink`）：App 连上这台电脑并打开那个会话；电脑没在这部手机上配对过就不处理。链接里只有电脑的公钥和随机的会话 ID，不带标题或内容。手机访问没打开过（电脑还没有密钥）时不带这个头。Bark 等不认 `Click` 的服务照旧只显示那句话。

### App 推送（UnifiedPush）

手机设置 → 通知 → 推送通知。推送由手机上的 UnifiedPush 分发应用（ntfy 最常见，F-Droid、应用商店和 GitHub 都有，不需要 Google 服务）收下，再交给 Antumi App 解密并显示，App 关着也能收到。通知标题是会话标题，正文按提醒种类由手机用自己的语言写，点开进入那个会话。

- **登记**：手机用 connector 库（`org.unifiedpush.android:connector`，本地 Expo 模块 `packages/mobile/modules/antumi-push`）向分发应用登记，每台配对过的电脑一个 instance（电脑公钥），并带上这台电脑的 VAPID 公钥（`mobile.pushKey`，私钥在 `<home>/mobile/vapid.json`，0600）。分发应用给出推送地址，connector 生成 Web Push 密钥；手机经 `mobile.setPush` 把地址和公钥交给电脑，core 按设备存在 `mobile_settings` 里（`subscriptions`）。只在连上电脑或刚打开开关时登记，分发应用之后的回复只转交，失败不会反复重试。
- **发送**：core 在发推送地址的同一时刻，把 `{ v, c: 电脑公钥, id: 会话 ID, alert, title }` 按 RFC 8291（aes128gcm）加密给每台登记过的手机，带 RFC 8292 的 VAPID 签名（`core/src/web-push.ts`，加密对照了 RFC 8291 附录的中间值）。推送服务回 404 或 410 时删掉这个地址；手机下次连上会重新交。ntfy 服务器只看得到密文。
- **显示**：原生服务（`AntumiPushService`）只认解密成功、电脑公钥和 instance 一致的消息；App 在前台且正看着那个会话时不弹。点通知以新任务打开 `antumi://chat?…`（旧任务带着它最初的链接，进程没了以后会用那个链接重建）。
- **撤销与停用**：电脑上撤销设备时删掉它的地址；手机取消配对时先告诉电脑再注销那个 instance；关掉开关时注销全部并告诉当前电脑，其他电脑的旧地址之后发不到手机（分发应用丢弃）。
- **限制**：只有 Android。刚装的 ntfy 没打开过时处于系统的停止状态，收不到登记请求，要先打开一次。小米、华为、OPPO 等系统会拦下唤醒已关闭 App 的请求，Antumi 和 ntfy 都要允许自启动、不限制省电；设置里有一行直达 App 的系统详情页。两种推送都开着时同一件事会收到两条，用 App 推送时可以清空电脑上的推送地址。
- **验证**：在 Android 模拟器（API 36）上用 ntfy 1.25.2（F-Droid 版）和 ntfy.sh：登记后电脑拿到地址；App 进程被杀掉后推送仍弹出通知、标题正文正确；冷启动点开进入对应会话；正看着的会话不弹，别的照弹。没在小米、华为等真机上验证过后台限制。

### 鸿蒙推送（Push Kit）

鸿蒙原生版（`packages/harmony`）不能用 UnifiedPush：HarmonyOS NEXT 上 App 关着时只有系统收得到推送，而系统只收华为 Push Kit 发来的。所以 core 用用户自己的华为服务账号直接调 Push Kit。

- **准备**：在 AppGallery Connect 为 App 开通推送服务，在 API Console 建「服务账号密钥」。建密钥时把公钥以**不带页头页尾的一行 base64** 交给华为：带 `-----BEGIN PUBLIC KEY-----` 页头的 PEM 会被华为存坏，此后签的令牌都报 80200001 认证错误。把下载的 JSON 补上私钥（`private_key`），存成 `<home>/mobile/harmony-push.json`（0600）。core 启动时读一次；没有这个文件或读不出时，welcome 里不带 `mobile-push-harmony`，手机不交令牌。
- **登记**：手机每次连上电脑都调 `pushService.getToken()`，再经同一个 `mobile.setPush` 交给电脑，订阅是 `{ harmony: <token> }`，和 Android 的 `{ endpoint, p256dh, auth }` 并列存在 `mobile_settings.subscriptions`。令牌可能变，所以每次都交。core 没有服务账号时拒绝这种订阅（`mobile-push-unsupported`）。
- **发送**：和 Web Push 同一时刻、同一组提醒（`conversationAlert`）。Huawei 替 App 显示通知，所以通知带文字：标题是会话标题，正文像聊天 App 的通知那样引用内容：本轮结束时是 Agent 这一轮最后说的那段话，等你回答或留了问题时是那个问题（前面加「等你回答：」「留了一个问题：」）。等你确认的操作不写命令和路径，只说「在等你确认或回答」；Agent 什么都没说、意外退出，或者 core 读不到那段话时，也按提醒种类写，和 ntfy 的说法一致。引用的文字去掉 Markdown 记号和代码块，合成一行，最多 200 个字符（`core/src/notice-excerpt.ts`）；先像频道回复那样遮掉看着像密钥的字串、把项目路径换成项目名、主目录换成 `~`（`redact`、`withoutMachinePaths`）。「最后说的那段话」取自正在运行的阶段的聊天记录（`ChatHost.turnReply`）：从这一轮的结束项往回找最近的一段 Agent 正文，碰到用户消息就停，所以中途说的「先看看文件」不算；不用存下来的消息，因为有的 Agent 存的是整轮拼在一起的文字。`notifyId` 取自会话 ID，同一会话新的提醒替换旧的；`foregroundShow: false`，App 在前台时不弹；`clickAction.data.open` 带 `encodeChatLink` 的链接，点开时 `EntryAbility`（`launchType: singleton`）从 want 里取出，连上那台电脑并打开会话。华为能看到标题和这段文字，和经它推送的任何 App 一样；不想让它看到，就不放 `harmony-push.json`，电脑不发华为推送。华为答 80300007 且令牌格式不对时删掉这个订阅，手机下次连上会再交。
- **通知类别**：没开「通知消息自分类权益」的 App，所有通知都按资讯营销类（`MARKETING`）处理：静默，只在通知中心的「更多通知」里，每台手机每天 2 到 5 条。所以默认发**测试消息**（`testMessage: true`，整个项目每天 1000 条，不受这个限制）。在 AGC 申请到「工作事项提醒」后，在 `harmony-push.json` 里加 `"category": "WORK"`，通知就会响铃、弹横幅，测试消息随之关闭；`"test_message"` 可以单独指定。
- **角标**：每条通知带 `badge.setNum`，是此刻等你确认或回答的会话数（protocol 的 `waitingCount`，最多 99），手机收到后桌面图标显示这个数。华为另有单独的「角标刷新消息」，只给开了「即时聊天」自分类权益的 App，这里不用：角标跟着已有的通知一起走，等的会话被别处回答了，图标上的数要等下一条通知或打开 App 时才更新。
- **撤销与停用**：电脑上撤销设备时删掉它的令牌；手机忘掉电脑前先发 `mobile.setPush(null)`，最多等 3 秒。
- **验证**：服务账号签名、请求体和失效令牌的处理有单测（`core/src/harmony-push.test.ts`），推送的文字和链接、引用回复和问题时遮掉密钥和路径、不写待确认的命令、令牌失效后删掉订阅、没有服务账号时拒绝令牌在 `core/src/mobile-service.test.ts` 里，取这一轮最后一段话在 `core/src/chat-host.test.ts`，去掉 Markdown 在 `core/src/notice-excerpt.test.ts`；手机交令牌、忘掉电脑时撤回、点开链接打开会话在 `packages/harmony/test/session.test.ts` 里对着真的网关和 core 测。鸿蒙真机上用调试证书的 App：Push Kit 返回 80000000，通知出现在「更多通知」里。

### 电脑掉线通知

在手机当前电脑的会话列表里打开设置，「电脑掉线通知」默认关闭，和上面的会话通知互不影响。开启后，电脑持续不可达超过 90 秒，手机会发一条系统通知，说明手机目前连不上这台电脑，标题是电脑名称，正文保留上次确认在线的时间；同一段掉线只发一条。可以另外开启「恢复通知」：只有这一次掉线通知确实被系统显示过，电脑重新连上时才再发一条。短暂断开又在宽限期内恢复的，不提醒。

开关和恢复选择按「电脑（配对）」保存，改动一台电脑不会影响另一台。新配对默认关闭。直连和经旧中转的连接共用本机判断，只要手机还在监听，首次连接失败或链路断开后就开始计时。手机的默认网络断开时暂停判断，网络恢复后先重连或通过 `system.environment` 探活，确认连接失败后再给完整的 90 秒。通知里的「上次在线」取这台电脑最后一次成功认证或探活应答的时间。系统暂停后台进程时，判断能否继续取决于系统是否仍让前台服务运行。App 完全关闭时收不到本地提醒。

Android 按电脑公钥和配对记录已送达的掉线通知。系统接受后同步保存，即使划掉通知，重启也会记住这段掉线。重新认证时原生侧立即清除这段记录，独立于恢复通知开关和手机端设置写盘。系统拒收的通知不计为送达，恢复通知若被拒收，只清理对应的旧掉线卡片。手动断开、关闭掉线通知、撤销、忘记或重新配对会清理对应配对的记录及卡片。

配置新版中转并在 Android 开启「App 推送」后，退出 App 后也能收到掉线通知。手机需要 ntfy 等可用的 UnifiedPush 分发应用和公网 HTTPS 推送端点。电脑在线时把加密通知和短期签名交给中转，每 6 小时刷新一次。中转检测到电脑的控制连接断开后等 90 秒，对仍有效的通知各提交一次。中转只在内存保留通知，重启后等电脑重新登记。电脑重连后发送对应的恢复消息，手机按同一配对合并本地和推送通知，并按手机记录显示上次在线时间。恢复消息先到时，手机忽略随后到达的同一轮掉线推送。

中转可以看到推送地址、短期授权和密文。请使用可信的中转和控制链路。中转只向解析出的公网 HTTPS 地址发送，同次请求固定到已检查的地址，且不跟随跳转。每台电脑最多登记 16 台手机的掉线推送，分发端最多保留单条消息 120 秒。使用旧中转或未配置 App 推送时，由手机继续本地判断。

Android 的通知提交和本地写盘分属两个系统。提交前先记下本次通知的身份，只有找到匹配的系统活动卡片才确认送达。如果进程恰好在系统接收后、保存确认前结束，重启会用仍在的卡片补记。如果此时卡片已被移除，手机无法确认曾经送达，下一次判断仍可发通知。如果进程在认证后的原生清除提交前结束，旧记录也可能保留到下次认证。

## 分阶段

**阶段一（已完成）**：core 的设备表、按连接授权、`mobile.*` 方法和 `mobile.changed` 通知、网关子进程；网关的监听、地址过滤、Noise 握手、配对状态机、分片与限流；桌面端的 设置 → 手机；Android App 的配对、会话列表、聊天、回答请求、发文字、打断和继续、重连、检查更新；文档和发布流程。

**阶段二（已完成）**：发图片、在最近项目里新建会话、改权限模式、模型和推理强度、只读任务看板、会话提醒规则移到 protocol、ntfy 推送、打开时验证指纹或面容。mDNS 改为由欢迎消息更新地址（见「网络与发现」）。

**阶段三（不做）**：原计划的中转服务和 APNs / FCM 推送取消。

## 安全清单

- core 仍只监听 `127.0.0.1`；对外端口只有网关，只接受私有地址，但身份只认配对密钥。
- 网关是可信代码，被攻破等于 core 被攻破；它保持最小，不执行命令、不碰文件。
- 未配对的连接拿不到任何数据；配对码一次性、5 分钟过期；待确认期间不转发 RPC；电脑上核对 6 位确认码后才授权。
- 内容端到端加密，每次连接重新握手，开场消息作为 prologue 绑定版本和模式。
- 授权在 core 里按设备执行：只读 / 可操作两档，方法和通知白名单，新 RPC 默认不开放。
- 可操作的手机和电脑一样能驱动会话、放宽权限，这是设计如此，和参考项目一致；配对确认框里写明，用户不放心就选「允许查看」。
- 撤销立即断开该设备所有连接，但不撤回已发的消息、不擦除离线缓存。
- 分片重组、并发连接、未完成请求都有上限，按设备计算；握手失败按来源地址限速。
- Antumi 中转不被信任：它只转发 Noise 密文，没有任何密钥。电脑用只留在本机的 Ed25519 密钥签中转每条连接给的随机数来证明身份，线路上没有能重放的秘密；签名绑定中转的地址，挪不到别的中转。邀请由签发方签名，中转只能检查、不能生成；一个邀请只放进一台电脑，绑定第一次用它的公钥；被移除的电脑 ID 和公钥都不能再回来。连旧版中转时退回旧的 `secret` 握手，它在 `ws://` 上明文传输。
- 经服务器中转时服务器不被信任：它只转发 Noise 密文；中转密钥存为 0600，服务器脚本里没有电脑和手机的私钥；下载的 wireproxy 先核对固定的 SHA-256。

## 实现状态与验证

已经验证的：

- Noise 实现与 cacophony 的 `Noise_XX_25519_ChaChaPoly_BLAKE2s`、`Noise_XXpsk3_25519_ChaChaPoly_BLAKE2s` 测试向量一致。
- 进程内的端到端测试（`core/src/mobile-link.test.ts`）：真实的 RPC 服务、网关和手机连接器，覆盖配对与确认码一致、授权先于处理函数、通知过滤、超过一条 Noise 消息的大帧、重连、不应答的地址不拖慢连接、拒绝未知设备和冒充的电脑、配对码错误时不消耗、拒绝配对、撤销。
- 掉线通知（`mobile/src/offline-alerts.test.ts`、`mobile/src/offline-preferences.test.ts`、`mobile/src/session-link.test.ts`）：持续离线超过宽限期才提醒、宽限期内恢复不提醒、每次掉线只一条、可选恢复、关闭设置、手机自己断网时暂停判断、网络恢复后重新给宽限、重启后不重发、系统拒收不算已提醒、切换电脑隔离每台设置、原生通知结果晚于切换或恢复时不误记。
- 用临时 `ANTUMI_HOME` 起真实的 daemon 和 core，经 RPC 打开手机访问，core fork 出网关子进程，Node 写的「手机」经局域网地址完成配对、调用 RPC、被拒绝写操作、被撤销。
- 打包后的 `gateway.mjs` 能作为子进程启动监听，IPC 断开即退出。
- 手机端通过 TypeScript 类型检查，`expo export --platform android` 能打出 Hermes 字节码包。

- Android 模拟器（API 36.1，arm64）上的 release 包，连临时 `ANTUMI_HOME` 的真实 core 和 Claude Code：配对链接打开 App 并完成配对、两边确认码一致、会话列表（等你 / 在跑 / 最近）、聊天页实时更新、在手机上批准写文件（Agent 真的写出了文件）、发文字、发图片（Agent 看到了图）、改权限模式（core 里生效）、在最近项目里新建会话、检查更新、core 退出后显示离线并在它回来后自动重连、撤销后显示被撤销并清掉缓存、同一部手机重新配对沿用原来的设备 ID、中文和英文界面、深色模式。
- Android 模拟器（API 36.1，arm64）上的独立调试包，连接临时 `ANTUMI_HOME` 的真实 core：长按和左滑打开会话菜单、归档后列表与电脑端记录同步、确认删除和取消删除、纵向滚动不触发菜单、只读连接不提供菜单、权限切换后自动重连并刷新菜单。
- 桌面端的 设置 → 手机 页面：截图核对了开关、状态、二维码、确认框和设备列表。

还没有验证的：

- **没在真机上跑过**：相机扫码（模拟器没有可用的相机画面）、指纹 / 面容、真实局域网和 Tailscale、App 退到后台再回来。
- **掉线通知没在真机上跑过**：还没验证 Android 系统省电策略对前台服务的影响，以及不同厂商系统结束后台进程后本地提醒还能持续多久。
- 各种 Agent 下多设备并发回答同一个请求的行为。


### 服务商选择

core 声明 `provider-selection-v2` 时，手机通过只读的 `modelProviders.list` 获取不含 API Key 的服务商列表，并订阅 `modelProviders.changed`。新建任务、会话和移交共用服务商、模型与推理强度选择，选择按电脑和 Agent 记住；服务商不可用时不改查本机模型。聊天选项可在空闲时调用 `conversations.setModelProvider` 更换非托管会话的服务商。手机不开放服务商配置写入，添加或修改仍在电脑端进行。
