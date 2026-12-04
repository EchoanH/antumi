import { compareConversations, conversationProject, type Conversation, type ConversationSort } from '@antumi/protocol'
import { folderName } from './labels'

export type ConversationProject = { key: string; name: string; path: string | null; conversations: Conversation[] }

export function conversationsByProject(conversations: readonly Conversation[], sort: ConversationSort, locale: string): ConversationProject[] {
  const sorted = [...conversations].sort((a, b) => compareConversations(a, b, sort, locale))
  const groups = new Map<string, ConversationProject>()
  const pinned: Conversation[] = []
  for (const conversation of sorted) {
    if (conversation.pinnedAt != null) {
      pinned.push(conversation)
      continue
    }
    const path = conversationProject(conversation) ?? null
    const key = path ? 'project:' + path : 'no-project'
    const group = groups.get(key) ?? { key, name: path ? folderName(path) : '', path, conversations: [] }
    group.conversations.push(conversation)
    groups.set(key, group)
  }
  const projects = [...groups.values()].sort((a, b) => Number(a.path === null) - Number(b.path === null) || a.name.localeCompare(b.name, locale))
  return pinned.length ? [{ key: 'pinned', name: '', path: null, conversations: pinned }, ...projects] : projects
}
