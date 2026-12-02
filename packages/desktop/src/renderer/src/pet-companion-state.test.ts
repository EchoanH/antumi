import { describe, expect, it } from 'vitest'
import { AgentProfile, Squad, SquadRun, Task, type Conversation } from '@antumi/protocol'
import { companionMood, deriveCompanionState, type CompanionSnapshot } from './pet-companion-state'
import { popupKey } from './request-popup'

const chat = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id, title: id, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [], managedWorkspace: true,
  sessionId: 'session', createdAt: 1, updatedAt: 1, lastExit: null, chat: { turn: 'idle' }, taskId: null, ...patch
})
const snapshot = (conversations: Conversation[], extra: Partial<CompanionSnapshot> = {}): CompanionSnapshot => ({
  tasks: {}, conversations: Object.fromEntries(conversations.map((c) => [c.id, c])), unseen: {}, ...extra
})
const request = { requestId: 'req', kind: 'approval' as const, tool: 'shell', title: 'Run?', decisions: ['allow' as const], open: 1 }
const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const squad = Squad.parse({ id: id(1), name: 'Team', leaderId: id(2), archivedAt: null, createdAt: 0, updatedAt: 0, members: [{ id: id(2), name: 'Lead', agent: 'claude', capability: 'readOnly' }, { id: id(4), name: 'Dev', agent: 'claude', capability: 'develop' }] })
const run = SquadRun.parse({ id: id(3), taskId: 'task', squad, leaderConversationId: id(5), state: 'running', permissionMode: 'ask', allowBypass: false, summary: null, works: [], createdAt: 0, updatedAt: 0 })

describe('companion state', () => {
  it('maps every activity to its compatible mood', () => {
    expect((['idle', 'thinking', 'tool_running', 'collaborating', 'awaiting_approval', 'awaiting_input', 'completed', 'failed'] as const).map(companionMood)).toEqual(['idle', 'running', 'running', 'running', 'waiting', 'waiting', 'review', 'failed'])
  })
  it('reports idle, thinking, real tools and completion without fabricating activity', () => {
    expect(deriveCompanionState(snapshot([])).state).toBe('idle')
    expect(deriveCompanionState(snapshot([chat('a')])).sessions[0]?.state).toBe('idle')
    const thinking = chat('a', { chat: { turn: 'running', doing: null } })
    expect(deriveCompanionState(snapshot([thinking]))).toMatchObject({ state: 'thinking', activeTool: null, sessions: [{ state: 'thinking', toolName: null, activityText: null }] })
    const tool = chat('a', { chat: { turn: 'running', doing: { tool: 'Bash', title: 'Build project' } } })
    expect(deriveCompanionState(snapshot([tool]))).toMatchObject({ state: 'tool_running', sessions: [{ activityText: 'Build project', toolName: expect.any(String) }] })
    expect(deriveCompanionState(snapshot([chat('a')], { unseen: { a: true } }))).toMatchObject({ state: 'completed', unreadCount: 1 })
  })
  it('prioritizes approval and actual questions over failures and running work', () => {
    const running = chat('run', { chat: { turn: 'running' } })
    const failed = chat('fail', { sessionId: null, lastExit: { code: 7, at: 2 } })
    const approval = chat('approval', { chat: { turn: 'awaiting', request } })
    const question = chat('question', { chat: { turn: 'idle', request: { ...request, kind: 'question', async: true } } })
    expect(deriveCompanionState(snapshot([running, failed])).state).toBe('failed')
    expect(deriveCompanionState(snapshot([running, failed, question])).state).toBe('awaiting_input')
    const s = snapshot([running, failed, question, approval])
    const result = deriveCompanionState(s)
    expect(result).toMatchObject({ state: 'awaiting_approval', mood: 'waiting', waitingCount: 2, failedCount: 1, attention: expect.any(Object) })
    expect(result.pendingQueue).toHaveLength(1)
    expect(deriveCompanionState(s, new Set([popupKey('approval', request)])).pendingQueue).toHaveLength(0)
    expect(deriveCompanionState(snapshot([chat('wait', { chat: { turn: 'awaiting' } })])).state).toBe('awaiting_input')
  })
  it('handles live failures, zero exit codes, task awaiting input and task review honestly', () => {
    expect(deriveCompanionState(snapshot([chat('a', { sessionId: null, lastExit: { code: 0, at: 1 } })])).state).toBe('idle')
    expect(deriveCompanionState(snapshot([chat('a')], { workFailure: { id: 'f', conversationId: 'a', kind: 'turn' } }))).toMatchObject({ state: 'failed', failedCount: 1 })
    const task = Task.parse({ id: 't', title: 'Task', details: '', status: 'running', repos: [], dependsOn: [], agent: 'claude', awaitingInput: true, conversationId: 'a', createdAt: 1, updatedAt: 1 })
    const idle = snapshot([chat('a')], { tasks: { t: task } })
    expect(deriveCompanionState(idle).state).toBe('awaiting_input')
    expect(deriveCompanionState({ ...idle, conversations: { a: chat('a'), b: chat('b', { chat: { turn: 'running' } }) } }).state).toBe('thinking')
    expect(deriveCompanionState({ ...idle, tasks: { t: { ...task, awaitingInput: false, status: 'review' } } })).toMatchObject({ state: 'completed', sessions: [expect.objectContaining({ isTask: true, state: 'completed', target: { kind: 'task', id: 't' } })] })
  })
  it('ignores stale live failures after recovery or while waiting', () => {
    const workFailure = { id: 'failure', conversationId: 'a', kind: 'turn' as const }
    expect(deriveCompanionState(snapshot([chat('a')], { workFailure }))).toMatchObject({ state: 'failed', failedCount: 1, sessions: [{ state: 'failed' }] })
    const recovered: Conversation[] = [
      chat('a', { chat: { turn: 'running' } }),
      chat('a', { lastTurn: { stageId: 'stage', id: 'turn', state: 'completed' } }),
      chat('a', { chat: { turn: 'awaiting', request } })
    ]
    expect(recovered.map((c) => deriveCompanionState(snapshot([c], { workFailure })).state)).toEqual(['thinking', 'idle', 'awaiting_approval'])
    for (const c of recovered) {
      const result = deriveCompanionState(snapshot([c], { workFailure }))
      expect(result.failedCount).toBe(0)
      expect(result.sessions[0]?.state).not.toBe('failed')
    }
    for (const conversations of [[], [chat('a', { archivedAt: 2 })], [chat('a', { helperOf: 'parent' })]]) {
      expect(deriveCompanionState(snapshot(conversations, { workFailure }))).toMatchObject({ state: 'idle', failedCount: 0 })
    }
  })
  it.each(['done', 'abandoned'] as const)('ignores awaitingInput on a %s task', (status) => {
    const task = Task.parse({ id: 't', title: 'Task', details: '', status, repos: [], dependsOn: [], agent: 'claude', awaitingInput: true, conversationId: 'a', createdAt: 1, updatedAt: 1 })
    expect(deriveCompanionState(snapshot([chat('a', { taskId: 't' })], { tasks: { t: task } }))).toMatchObject({ state: 'idle', waitingCount: 0, sessions: [{ state: 'idle' }] })
    expect(deriveCompanionState(snapshot([], { tasks: { t: task } }))).toMatchObject({ state: 'idle', waitingCount: 0 })
  })
  it('recognizes multiple agents, delegation and a running squad including an idle leader', () => {
    const running = chat('a', { chat: { turn: 'running' } })
    expect(deriveCompanionState(snapshot([running, chat('b', { chat: { turn: 'running' } })]))).toMatchObject({ state: 'collaborating', activeCount: 2, collaboratingCount: 2 })
    expect(deriveCompanionState(snapshot([chat('delegate', { chat: { turn: 'idle' }, delegation: { open: 1, awaiting: 0, writing: false } })]))).toMatchObject({ state: 'collaborating', activeCount: 1, collaboratingCount: 1, sessions: [{ state: 'collaborating' }] })
    expect(deriveCompanionState(snapshot([chat(id(5))], { squadRuns: { [run.id]: run } }))).toMatchObject({ state: 'collaborating', activeCount: 1, sessions: [{ isSquad: true, squadName: 'Team', state: 'collaborating' }] })
  })
  it('sorts by priority then newest activity and includes at most four recent idle parents', () => {
    const result = deriveCompanionState(snapshot([
      chat('idle', { updatedAt: 99 }), chat('done', { updatedAt: 90 }), chat('run', { chat: { turn: 'running' } }),
      chat('fail', { sessionId: null, lastExit: { code: 1, at: 2 } }),
      chat('old-question', { chat: { turn: 'awaiting' } }), chat('new-question', { chat: { turn: 'awaiting' }, updatedAt: 5 }),
      chat('child', { parentConversationId: 'parent' }), chat('archived', { archivedAt: 1, chat: { turn: 'running' } }),
      chat('helper', { helperOf: 'parent', chat: { turn: 'running' } })
    ], { unseen: { done: true } }))
    expect(result.sessions.map((e) => e.conversationId)).toEqual(['new-question', 'old-question', 'fail', 'run', 'done', 'idle'])
    expect(deriveCompanionState(snapshot(Array.from({ length: 10 }, (_, i) => chat(String(i), { updatedAt: i })))).sessions.map((e) => e.conversationId)).toEqual(['9', '8', '7', '6'])
  })
  it('uses the saved profile name and project from real Core data', () => {
    const profile = AgentProfile.parse({ id: id(9), name: 'Architect', agent: 'claude', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
    const result = deriveCompanionState(snapshot([chat('a', { profile, projectPaths: ['D:/project'] })]))
    expect(result.sessions[0]).toMatchObject({ agentName: 'Architect', profileId: profile.id, projectPath: 'D:/project', projectName: 'project' })
  })
})
