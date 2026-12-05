import { conversationAsking, conversationWaiting, isHelper, type Conversation } from '@antumi/protocol'

// Live updates deliver internal conversations so approval alerts can still open their chat;
// the main list mirrors conversations.list(includeTasks, includeDelegates) and shows delegated
// members only while they wait on the user.
export function isListedMobileConversation(conversation: Conversation): boolean {
  if (isHelper(conversation) || conversation.archivedAt != null || conversation.channel) return false
  if (conversation.squadRunId || conversation.discussionId) return false
  return !conversation.parentConversationId || conversationWaiting(conversation) || conversationAsking(conversation)
}
