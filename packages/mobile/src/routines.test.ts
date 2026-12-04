import { expect, it } from 'vitest'
import type { Conversation } from '@antumi/protocol'
import { groupedUnderRoutine } from './routines'

it('keeps routine conversations that need an answer in the main list', () => {
  const conversation: Conversation = {
    id: 'conversation', routineId: 'routine', title: 'Daily report', titleLocked: true, agent: 'codex',
    workspacePath: '/project', projectPaths: ['/project'], managedWorkspace: false, sessionId: 'session',
    createdAt: 0, updatedAt: 0, chat: { turn: 'idle' }
  }
  const routineIds = new Set(['routine'])
  expect(groupedUnderRoutine(conversation, routineIds)).toBe(true)
  expect(groupedUnderRoutine({ ...conversation, chat: { turn: 'awaiting' } }, routineIds)).toBe(false)
  expect(groupedUnderRoutine({
    ...conversation,
    chat: { turn: 'idle', request: { requestId: 'question', kind: 'question', title: 'Choose a date', tool: null, decisions: [], open: 1, async: true } }
  }, routineIds)).toBe(false)
})
