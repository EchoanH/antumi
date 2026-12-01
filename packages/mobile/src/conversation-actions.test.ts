import { describe, expect, it } from 'vitest'
import type { Conversation } from '@antumi/protocol'
import { canArchiveConversation, canManageConversation } from './conversation-actions'

const conversation: Conversation = {
  id: 'conversation', title: '', titleLocked: false, agent: 'codex', workspacePath: '/project', projectPaths: ['/project'],
  managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0, chat: { turn: 'idle' }
}

describe('mobile conversation actions', () => {
  it('leaves task and managed member conversations with their owner', () => {
    for (const field of ['taskId', 'parentConversationId', 'squadRunId', 'discussionId', 'helperOf'] as const) {
      const member = { ...conversation, [field]: 'owner' }
      expect(canManageConversation(member), field).toBe(false)
      expect(canArchiveConversation(member), field).toBe(false)
    }
  })

  it('offers deletion during work but waits for an idle agent before archiving', () => {
    expect(canArchiveConversation(conversation)).toBe(true)
    expect(canArchiveConversation({ ...conversation, sessionId: null, chat: null })).toBe(true)
    for (const turn of ['running', 'awaiting'] as const) {
      const busy = { ...conversation, chat: { turn } }
      expect(canManageConversation(busy)).toBe(true)
      expect(canArchiveConversation(busy)).toBe(false)
    }
    expect(canArchiveConversation({ ...conversation, starting: true })).toBe(false)
    expect(canArchiveConversation({ ...conversation, chat: null })).toBe(false)
  })
})
