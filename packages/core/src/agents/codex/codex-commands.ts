import { CODEX_CHAT_COMMANDS, commandMatches, commandOf, type ChatCommand } from '@antumi/protocol'
import { offeredCommand } from '../../agent-commands'

// The app server expands no slash command: Antumi offers the TUI's /compact and /review as the
// methods behind them, and each skill as a message that carries it.

export type CodexSkill = { name: string; description: string; path: string }

export function codexCommands(skills: readonly CodexSkill[]): ChatCommand[] {
  const builtIn = Object.values(CODEX_CHAT_COMMANDS)
  const taken = new Set<string>(builtIn.map((command) => command.name))
  // A skill with the same name can still take arguments that the built-in refuses.
  return [
    ...builtIn.map((command): ChatCommand => skills.some((skill) => skill.name === command.name) ? { ...command, argumentMode: 'any' } : command),
    ...skills.filter((skill) => !taken.has(skill.name)).map((skill) => ({ ...offeredCommand(skill.name, skill.description, null), kind: 'skill' as const }))
  ]
}

export type CodexCommand =
  | { kind: 'compact' }
  | { kind: 'review'; branch: string | null }
  | { kind: 'skill'; skill: CodexSkill }

// What a message asks of the app server, when it names one of the commands offered; null for a
// message to send as it is.
export function codexCommand(text: string, skills: readonly CodexSkill[]): CodexCommand | null {
  const command = commandOf(text)
  if (!command) return null
  if (commandMatches(CODEX_CHAT_COMMANDS.compact, command)) return { kind: 'compact' }
  if (commandMatches(CODEX_CHAT_COMMANDS.review, command)) return { kind: 'review', branch: command.args || null }
  const skill = skills.find((each) => each.name === command.name)
  return skill ? { kind: 'skill', skill } : null
}

// The request a command makes, as the frame `thread/compact/start` or `review/start` would be.
export function commandRequest(command: Exclude<CodexCommand, { kind: 'skill' }>, id: string, threadId: string): { id: string; method: string; params: Record<string, unknown> } {
  if (command.kind === 'compact') return { id, method: 'thread/compact/start', params: { threadId } }
  const target = command.branch ? { type: 'baseBranch', branch: command.branch } : { type: 'uncommittedChanges' }
  return { id, method: 'review/start', params: { threadId, target, delivery: 'inline' } }
}

// The message a command request stands for, as the chat shows it: read off the frame, so a stage
// rebuilt from its log shows the same.
export function requestText(method: string, params: unknown): string | null {
  if (method === 'thread/compact/start') return '/compact'
  if (method !== 'review/start' || typeof params !== 'object' || params === null || !('target' in params)) return null
  const target = params.target
  const branch = typeof target === 'object' && target !== null && 'branch' in target && typeof target.branch === 'string' ? target.branch : null
  return branch ? `/review ${branch}` : '/review'
}
