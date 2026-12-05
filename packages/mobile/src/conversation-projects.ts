import { compareConversations, conversationProject, type Conversation, type ConversationSort, type Task } from '@antumi/protocol'
import { folderName } from './labels'

export type ConversationProject = { key: string; name: string; path: string | null; conversations: Conversation[] }

type TaskProjects = Readonly<Record<string, Pick<Task, 'repos'>>>

export function conversationListProject(conversation: Conversation, tasks: TaskProjects): string | undefined {
  // The task keeps its original project while the conversation follows its working directory.
  const task = conversation.taskId ? tasks[conversation.taskId] : undefined
  return task?.repos[0]?.path ?? conversationProject(conversation)
}

export function conversationsByProject(conversations: readonly Conversation[], sort: ConversationSort, locale: string, tasks: TaskProjects): ConversationProject[] {
  const sorted = [...conversations].sort((a, b) => compareConversations(a, b, sort, locale))
  const groups = new Map<string, ConversationProject>()
  const pinned: Conversation[] = []
  for (const conversation of sorted) {
    if (conversation.pinnedAt != null) {
      pinned.push(conversation)
      continue
    }
    const path = conversationListProject(conversation, tasks) ?? null
    const key = path ? 'project:' + path : 'no-project'
    const group = groups.get(key) ?? { key, name: path ? folderName(path) : '', path, conversations: [] }
    group.conversations.push(conversation)
    groups.set(key, group)
  }
  const projects = [...groups.values()].sort((a, b) => Number(a.path === null) - Number(b.path === null) || a.name.localeCompare(b.name, locale))
  return pinned.length ? [{ key: 'pinned', name: '', path: null, conversations: pinned }, ...projects] : projects
}
