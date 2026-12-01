import { t } from './i18n'
import { CHAT_COMMAND_ARGUMENTS, commandMatches, commandOf, type ChatCommand, type SavedChatCommand } from '@antumi/protocol'
import { isInside } from './terminal-commands'

// A command the composer offers: the user's own, which it expands into the input, or the agent's,
// which goes to the agent as typed.
export type CommandEntry =
  | { source: 'antumi'; name: string; description: string; argumentHint: string | null; command: SavedChatCommand }
  | (ChatCommand & { source: 'agent'; kind: 'command' | 'skill' })

export function antumiEntries(commands: readonly SavedChatCommand[], projectPaths: readonly string[]): CommandEntry[] {
  return commands
    .filter((command) => command.projectPath === null || projectPaths.some((project) => isInside(project, command.projectPath ?? '')))
    .map((command) => ({
      source: 'antumi',
      name: command.name,
      description: command.description || command.prompt.split('\n')[0] || '',
      argumentHint: takesArguments(command) ? t('chatCommands.arguments') : null,
      command
    }))
}

// The pinned ones a conversation on these projects shows above its composer, in the order pinned.
export function pinnedCommands(commands: readonly SavedChatCommand[], projectPaths: readonly string[]): SavedChatCommand[] {
  return antumiEntries(commands.filter((command) => command.pinnedAt != null), projectPaths)
    .flatMap((entry) => entry.source === 'antumi' ? [entry.command] : [])
    .sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0))
}

export function agentEntries(commands: readonly ChatCommand[], builtIn: readonly ChatCommand[] = []): CommandEntry[] {
  return commands.map((command) => ({
    ...command,
    argumentMode: command.argumentMode ?? builtIn.find((entry) => entry.name === command.name)?.argumentMode,
    source: 'agent',
    kind: command.kind ?? 'command'
  }))
}

export function isAgentCommand(text: string, entries: readonly CommandEntry[]): boolean {
  const input = commandOf(text)
  return input !== null && entries.some((entry) => entry.source === 'agent' && commandMatches(entry, input))
}

// Drafts only complete names; skills always wait for the user's task before being sent.
export function commandSelection(entry: CommandEntry, complete: boolean): { text: string; send: boolean } {
  if (complete || (entry.source === 'antumi' && entry.argumentHint) || (entry.source === 'agent' && entry.kind === 'skill')) {
    return { text: `/${entry.name} `, send: false }
  }
  return entry.source === 'antumi'
    ? { text: expandPrompt(entry.command.prompt, ''), send: false }
    : { text: `/${entry.name}`, send: true }
}

export function takesArguments(command: Pick<SavedChatCommand, 'prompt'>): boolean {
  return command.prompt.includes(CHAT_COMMAND_ARGUMENTS)
}

// What the menu filters by: the name being typed, while the input holds nothing else.
export function commandQuery(text: string): string | null {
  const match = /^\/(\S*)$/.exec(text)
  return match ? (match[1] ?? '') : null
}

// Names that start with the query first, then names with it inside, then descriptions with it;
// each source keeps its own order.
export function matchCommands(entries: readonly CommandEntry[], query: string): CommandEntry[] {
  const needle = query.toLowerCase()
  const rank = (entry: CommandEntry) => {
    const name = entry.name.toLowerCase()
    if (name.startsWith(needle)) return 0
    if (name.includes(needle)) return 1
    return needle && entry.description.toLowerCase().includes(needle) ? 2 : -1
  }
  return entries
    .map((entry, index) => ({ entry, index, rank: rank(entry) }))
    .filter((each) => each.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((each) => each.entry)
}

// A prompt with what followed the command's name in place of $ARGUMENTS, or after it when it has none.
export function expandPrompt(prompt: string, args: string): string {
  const typed = args.trim()
  if (prompt.includes(CHAT_COMMAND_ARGUMENTS)) return prompt.split(CHAT_COMMAND_ARGUMENTS).join(typed).trim()
  return typed ? `${prompt}\n\n${typed}` : prompt
}

// The user's own command a message names, with what follows it: `/name args`.
export function typedAntumiCommand(text: string, entries: readonly CommandEntry[]): { command: SavedChatCommand; args: string } | null {
  const input = commandOf(text)
  if (!input) return null
  const name = input.name.toLowerCase()
  const entry = entries.find((each) => each.source === 'antumi' && each.name.toLowerCase() === name)
  return entry?.source === 'antumi' ? { command: entry.command, args: input.args } : null
}
