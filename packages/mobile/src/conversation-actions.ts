import type { Conversation } from '@antumi/protocol'

export function canManageConversation(conversation: Conversation): boolean {
  return !conversation.taskId && !conversation.parentConversationId && !conversation.squadRunId && !conversation.discussionId && !conversation.helperOf
}

export function canArchiveConversation(conversation: Conversation): boolean {
  return canManageConversation(conversation) && !conversation.starting
    && (!conversation.sessionId || conversation.chat?.turn === 'idle')
}
