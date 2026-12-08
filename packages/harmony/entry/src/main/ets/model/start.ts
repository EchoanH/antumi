import { flagOf, isRecord, recordOrNull, recordsOf, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonValue } from '../link/json'
import type { ChatModel } from './chat'
import type { ModelProvider } from './usage'
import { providerServes } from './usage'

// What a new conversation or a handoff starts with, as the Android app's pickers: an agent the
// computer has ready, in recent projects, and the mode, model and effort it begins in. The agents'
// rules (start modes, setup) are protocol's agent descriptors.

export interface StartModel extends ChatModel {
  isDefault: boolean
  autoMode: boolean
}

interface AgentStart {
  startModes: string[]
  defaultStartMode: string
  bypass: boolean
  autoMode: boolean
  // account, provider or first-use: what it needs before it can run.
  setup: string
}

const AGENTS: Record<string, AgentStart> = {
  claude: { startModes: ['ask', 'acceptEdits', 'plan'], defaultStartMode: 'auto', bypass: true, autoMode: true, setup: 'account' },
  codex: { startModes: ['acceptEdits', 'ask', 'plan', 'readOnly'], defaultStartMode: 'acceptEdits', bypass: true, autoMode: false, setup: 'account' },
  cursor: { startModes: ['ask', 'plan', 'readOnly', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  opencode: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'provider' },
  pi: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'provider' },
  dsh: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'provider' },
  antigravity: { startModes: ['ask', 'acceptEdits'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'first-use' },
  zcode: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  kimi: { startModes: ['ask', 'plan', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  gemini: { startModes: ['ask', 'acceptEdits', 'plan'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'account' },
  codebuddy: { startModes: ['ask', 'acceptEdits', 'plan', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  codearts: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'account' },
  trae: { startModes: ['acceptEdits', 'plan', 'auto'], defaultStartMode: 'acceptEdits', bypass: true, autoMode: true, setup: 'account' },
  omp: { startModes: ['ask', 'acceptEdits', 'plan', 'readOnly'], defaultStartMode: 'ask', bypass: true, autoMode: false, setup: 'provider' },
  hermes: { startModes: ['ask', 'acceptEdits', 'auto'], defaultStartMode: 'ask', bypass: false, autoMode: true, setup: 'account' },
  mcode: { startModes: ['ask', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  workbuddy: { startModes: ['ask', 'acceptEdits', 'plan', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  qoder: { startModes: ['ask', 'acceptEdits', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  qodercn: { startModes: ['ask', 'acceptEdits', 'auto'], defaultStartMode: 'ask', bypass: true, autoMode: true, setup: 'account' },
  kiro: { startModes: ['ask', 'acceptEdits'], defaultStartMode: 'ask', bypass: false, autoMode: false, setup: 'account' }
}

export const AGENT_ORDER = ['claude', 'codex', 'cursor', 'opencode', 'pi', 'dsh', 'antigravity', 'zcode', 'kimi', 'gemini', 'codebuddy', 'codearts', 'trae', 'omp', 'hermes', 'workbuddy', 'mcode', 'qoder', 'qodercn', 'kiro']

// The modes an agent starts in with this model: its own, auto where the model takes it, then
// bypass where the agent has one (protocol's startModes).
export function startModes(agent: string, model: StartModel | null): string[] {
  const known = AGENTS[agent]
  if (known === undefined) return ['ask']
  const out = known.startModes.slice()
  if (model !== null && model.autoMode && known.autoMode && out.indexOf('auto') < 0) out.push('auto')
  if (known.bypass) out.push('bypass')
  return out
}

export function defaultStartMode(agent: string, offered: string[]): string {
  const known = AGENTS[agent]
  if (known === undefined) return offered.length > 0 ? offered[0] : 'ask'
  return offered.indexOf(known.defaultStartMode) >= 0 ? known.defaultStartMode : known.startModes[0]
}

// The agents the computer can run now, in the order the desktop lists them: installed and working,
// and signed in, on a provider that serves them, or ready to sign in on first use, as
// protocol's agentReadiness counts ready, unknown-auth and authorize-on-use.
export function readyAgents(environment: JsonValue | undefined, providers: ModelProvider[]): string[] | null {
  const record = recordOrNull(environment)
  if (record === null) return null
  const checks = new Map<string, Record<string, JsonValue>>()
  for (const check of recordsOf(record['checks'])) {
    const tool = textOrNull(check['tool'])
    if (tool !== null) checks.set(tool, check)
  }
  const out: string[] = []
  for (const agent of AGENT_ORDER) {
    const check = checks.get(agent)
    const known = AGENTS[agent]
    if (check === undefined || known === undefined) continue
    const status = textOf(check['status'], 'missing')
    if (status !== 'ok' || textOrNull(check['problem']) !== null) continue
    const signedIn = check['signedIn']
    if (signedIn === true) {
      out.push(agent)
      continue
    }
    if (providers.some((provider: ModelProvider) => providerServes(provider, agent))) {
      out.push(agent)
      continue
    }
    if (known.setup === 'first-use' || signedIn === null) out.push(agent)
  }
  return out
}

export function parseCatalog(value: JsonValue | undefined): StartModel[] | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const out: StartModel[] = []
  for (const model of recordsOf(record['models'])) {
    const id = textOrNull(model['id'])
    // A model a stage runs under another name is never offered to a new chat.
    if (id === null || flagOf(model['unlisted'])) continue
    out.push({
      id: id,
      label: textOf(model['label'], id),
      description: textOrNull(model['description']),
      efforts: textsOf(model['efforts']),
      isDefault: flagOf(model['isDefault']),
      autoMode: flagOf(model['autoMode'])
    })
  }
  return out
}

export function defaultModel(models: StartModel[]): StartModel | null {
  return models.find((model: StartModel) => model.isDefault) ?? (models.length > 0 ? models[0] : null)
}

// Whether a project is a git repo, from projects.branches; null when the computer cannot say.
export function isGit(value: JsonValue | undefined): boolean | null {
  return isRecord(value) && typeof value['git'] === 'boolean' ? value['git'] : null
}
