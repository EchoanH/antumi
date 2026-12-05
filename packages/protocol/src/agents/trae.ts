import type { AgentDescriptor } from './agent-descriptor'

// TRAE CLI 2.0's own ACP modes (Workspace Edit, Plan, Auto, Full Access), named in Chinese as the
// other agents' are. Workspace Edit works freely inside the project's sandbox and asks before going
// beyond it, so it is Antumi's acceptEdits; Plan does not stop a write by itself, so it is no
// read-only mode (the driver refuses writes for read-only stages instead).
export const trae: AgentDescriptor = {
  translations: { en: {
    modes: {
      acceptEdits: { label: 'Workspace Edit', description: 'Work freely in the project; ask before going beyond it' },
      plan: { label: 'Plan', description: 'Read code and propose a plan; execute after your approval' },
      auto: { label: 'Auto', description: 'Same as Workspace Edit, but an AI reviewer settles requests that would ask' },
      bypass: { label: 'Full Access', description: 'No approval prompts or sandbox restrictions' }
    },
    environment: {
      role: 'Runs with `traecli acp serve` in chat. Requires TRAE CLI 2.0.',
      install: 'macOS / Linux: sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"  ·  Windows (PowerShell): irm https://trae.cn/trae-cli/install_v2.ps1 | iex',
      signIn: 'Run traecli login in a terminal',
      outdated: { status: 'Requires TRAE CLI 2.0', hint: ', version 0.217.0 or later; TRAE CLI 1.0 does not speak ACP' }
    },
    usageWhere: 'Check each account in Settings → Accounts',
    accountSites: [{ id: 'cn', label: 'China (trae.cn)' }, { id: 'intl', label: 'International (trae.ai)' }]
  } },
  label: 'TRAE CLI',
  cli: 'traecli',
  setup: 'account',
  accountSites: [{ id: 'cn', label: '国内版（trae.cn）' }, { id: 'intl', label: '国际版（trae.ai）' }],
  modes: {
    acceptEdits: { label: '工作区编辑', description: '在项目里自由修改，越界时才问' },
    plan: { label: '规划', description: '只读代码、给出计划，你确认后才动手' },
    auto: { label: '自动审查', description: '权限同工作区编辑，需要确认的操作交给 AI 审查' },
    bypass: { label: '完全访问', description: '什么都不问，也不受沙箱限制' }
  },
  startModes: ['acceptEdits', 'plan', 'auto'],
  defaultStartMode: 'acceptEdits',
  // Its fast models for small jobs (titles, translations), as its catalog names them.
  quickModels: [/^doubao-seed-[\d.]+-turbo$/i, /-flash$/i],
  discussionMode: 'plan',
  readOnlyMode: 'plan',
  unattendedModes: ['auto'],
  capabilities: { readOnly: false, unattended: true, bypass: true, autoMode: true, pathMentions: false, optionsWhileBusy: false, skills: false, userMcp: true, modelProviders: [], accounts: true, turnMetrics: { tps: true } },
  environment: {
    role: '聊天界面以 `traecli acp serve` 运行它，需要 TRAE CLI 2.0。',
    install: 'macOS / Linux：sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"  ·  Windows（PowerShell）：irm https://trae.cn/trae-cli/install_v2.ps1 | iex',
    signIn: '在终端里运行 traecli login',
    outdated: { status: '需要 TRAE CLI 2.0', hint: '，并使用 0.217.0 以上版本；TRAE CLI 1.0 不支持 ACP' }
  },
  usageWhere: '在 设置 → 账号 里查看各账号的额度'
}
