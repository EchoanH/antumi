import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AutoInvestigationConfig, Conversation, type SourceIssue, type SourceOutcome, type SourceTaskProposal } from '@antumi/protocol'
import { TaskStore } from './task-store'
import { ConversationStore } from './conversation-store'
import { SourceInvestigationStore, type InvestigationRun } from './source-investigation-store'
import { SourceInvestigationService, investigationPermission, repairReply, type InvestigationSnapshot } from './source-investigation-service'

const issue = (key: string): SourceIssue => ({ key, title: `Bug ${key}`, url: `https://example.test/${key}`, status: 'Open', statusCategory: 'todo', type: 'Bug', priority: null, updatedAt: null })
const enabled = AutoInvestigationConfig.parse({ enabled: true, agent: 'cursor', projectPaths: ['/project'], note: 'Check related tests', model: 'model', effort: 'high' })

describe('automatic source investigations', () => {
  let dir: string
  let tasks: TaskStore
  let store: SourceInvestigationStore
  let service: SourceInvestigationService
  let clock: number
  let snapshots: Map<string, InvestigationSnapshot>
  let conversations: Map<string, Conversation>
  let idle: Set<string>
  let receipts: Map<string, 'submitted' | 'uncertain'>
  let capacity: boolean
  let availability: string | null
  let validation: Promise<void> | null
  let launched: InvestigationRun[]
  let retried: InvestigationRun[]
  let recoveredImages: string[]
  let reports: Map<string, SourceOutcome>
  const createTask = vi.fn(async (proposal: SourceTaskProposal, _run: InvestigationRun) => tasks.create(proposal.title))
  const snapshot = () => snapshots.get('demo/default')!
  function makeService() {
    service = new SourceInvestigationService(store, {
      snapshot: (provider, instance) => snapshots.get(`${provider}/${instance}`) ?? null,
      validate: async () => { if (validation) await validation }, available: () => availability, capacity: () => capacity,
      getConversation: (id) => conversations.get(id) ?? null,
      idle: (id) => idle.has(id), receipt: (id) => receipts.get(id) ?? null,
      launch: async (run) => {
        launched.push(run)
        conversations.set(run.id, Conversation.parse({ id: run.id, title: run.title, titleLocked: true, agent: run.config?.agent,
          workspacePath: '/project', projectPaths: ['/project'], managedWorkspace: false, sessionId: null,
          createdAt: clock, updatedAt: clock, autoInvestigationId: run.id,
          preparing: { step: 'issue', error: null } }))
      },
      retry: async (run) => { retried.push(run); edit(run.id, { preparing: { step: 'issue', error: null } }) },
      resumeImages: async (run) => { recoveredImages.push(run.id) },
      investigationTask: (id) => tasks.taskForInvestigation(id),
      reportOutcome: (id) => reports.get(id),
      finishTask: (id, status) => tasks.update(tasks.taskForInvestigation(id)!.id, { status }),
      createTask,
      changed: () => {}
    }, () => clock)
  }
  function edit(id: string, patch: Partial<Conversation>) {
    const current = conversations.get(id)
    if (!current) throw new Error('missing conversation')
    conversations.set(id, { ...current, ...patch })
  }
  async function discover(...keys: string[]) {
    snapshots.set('demo/default', { ...snapshot(), issues: keys.map(issue), refreshedAt: ++clock })
    service.accept(snapshot())
    await service.tick()
  }
  async function begin(id: string) {
    edit(id, { preparing: null, sessionId: `session-${id}`, chat: { turn: 'running' } })
    receipts.set(id, 'submitted')
    service.submitted(id)
    await service.tick()
  }
  function reserveTask(id: string) {
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: issue('D-2').url }
    const chats = new ConversationStore(path.join(dir, 'core.db'))
    chats.create('cursor', '/project', ['/project'], id, {}, null, null, null, null, { source, title: 'Bug D-2', automaticId: id })
    chats.close()
    edit(id, { source })
    return tasks.create('Bug D-2', { source }, { id: 'reserved-task', investigationId: id, investigationOnly: true, write() {} })
  }
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-auto-investigation-'))
    tasks = new TaskStore(path.join(dir, 'core.db'))
    store = new SourceInvestigationStore(path.join(dir, 'core.db'))
    clock = new Date(2026, 10, 11, 12).getTime()
    snapshots = new Map([['demo/default', { provider: 'demo', instance: 'default', binding: 'demo-account', scope: 'mine', issues: [issue('D-1')], handled: new Set(), healthy: true, refreshedAt: clock }]])
    conversations = new Map(); idle = new Set(); receipts = new Map(); capacity = true; availability = null; validation = null; launched = []; retried = []; recoveredImages = []
    reports = new Map()
    createTask.mockClear()
    makeService()
    service.reconciled()
  })
  afterEach(async () => { await service.stop(); tasks.close(); rmSync(dir, { recursive: true, force: true }) })

  it('keeps repair policy when an older client edits investigation settings and can disable the source', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await service.save('demo', 'default', { ...enabled, note: 'Changed by older client' })
    expect(service.info('demo', 'default').config.autoFix).toEqual(autoFix)
    await service.save('demo', 'default', { ...enabled, enabled: false })
    expect(service.info('demo', 'default').config.enabled).toBe(false)
  })

  it('allows the coordinator to choose projects without a required project or type list', async () => {
    await service.save('demo', 'default', { ...enabled, projectPaths: [] })
    await discover('D-1', 'D-2')
    expect(launched[0]?.config).toMatchObject({ projectPaths: [] })
  })

  it('clears a legacy read-only eligibility block and uses the saved agent', async () => {
    await service.save('demo', 'default', enabled)
    const config = { ...enabled, agent: 'gemini' as const, permissionMode: 'ask' as const }
    store.saveSetting({ ...store.setting('demo', 'default')!, config, reason: 'agent-read-only-unsupported' })
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
    expect(launched[0]).toMatchObject({ key: 'D-2', config })
    expect(service.info('demo', 'default').summary.reason).toBeNull()
  })

  it.each([
    ['开始修复。', 'as-proposed'],
    ['开始修复吧！', 'as-proposed'],
    ['就按这个方案修', 'as-proposed'],
    ['请帮我修复这个问题', 'as-proposed'],
    ['开始修复，只改 API，Web 作为参考', 'with-scope'],
    ['只改 API，Web 仅作参考', 'with-scope'],
    ['请修复 API，Web 只读', 'with-scope'],
    ['Start the repair, change the API only', 'with-scope'],
    ['可以开始修复吗', null],
    ['开始修复，如果不影响其他项目', null],
    ['开始修复，但是先别改代码', null],
    ['先别开始修复', null],
    ['只改 API 的话，会不会影响 Web', null],
    ['只改 API 的方案是什么', null],
    ['怎么修复这个问题？', null],
    ['修复这个问题之前，先解释一下', null]
  ])('recognizes only an explicit repair reply: %s', (text, intent) => {
    expect(repairReply(text)).toBe(intent)
  })

  it.each(['use-draft', 'first-draft', 'revise-scope', 'no-new-draft', 'failed-send', 'failed-turn', 'queued-correction'] as const)(
    'starts a repair from the original investigation chat only with a delivered reply and matching draft (%s)',
    async (variant) => {
      await service.save('demo', 'default', enabled)
      await discover('D-1', 'D-2')
      const id = launched[0]!.id
      const task = reserveTask(id)
      const start = vi.fn(async (_id: string, _draftId: string) => task)
      service.setRepairStarter(start)
      await begin(id)
      const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
      if (variant !== 'first-draft') await service.proposeTask(id, proposal)
      idle.add(id)
      edit(id, { chat: { turn: 'idle' } })
      await service.tick()
      const previous = service.taskDraft(id)
      expect(service.beforeUserReply(id, '怎么修复这个问题？', 'question')).toBeUndefined()
      const scoped = variant === 'revise-scope' || variant === 'no-new-draft'
      const ref = 'repair-reply'
      const sent = service.beforeUserReply(id, scoped ? '只改 API，Web 作为参考' : '开始修复', ref)
      expect(sent).toBeTypeOf('function')
      service.takeover(id)
      sent?.(variant !== 'failed-send')
      const turn = { kind: 'turn', id: 'turn:another-message', stageId: 'stage', revision: 1, at: clock, state: 'completed', durationMs: 1, error: null } as const
      service.replyTurn(id, [turn])
      // A write receipt or an earlier turn ending can arrive before the driver turns busy.
      await service.tick()
      expect(start).not.toHaveBeenCalled()
      idle.delete(id)
      if (variant === 'first-draft') {
        expect(previous).toBeNull()
        await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft', startsAfterReply: true })
      }
      if (variant === 'revise-scope') {
        await expect(service.proposeTask(id, { ...proposal, repos: [...proposal.repos, { path: '/web', reference: true }] }))
          .resolves.toEqual({ kind: 'draft', startsAfterReply: true })
        expect(service.taskDraft(id)?.id).not.toBe(previous?.id)
      }
      if (variant === 'queued-correction') service.beforeUserReply(id, '先别修', 'queued-correction', false)
      idle.add(id)
      service.replyTurn(id, [{ ...turn, id: `turn:${ref}`, state: variant === 'failed-turn' ? 'failed' : 'completed' }])
      await service.tick()
      await service.tick()
      if (variant === 'use-draft' || variant === 'first-draft' || variant === 'revise-scope') {
        expect(start).toHaveBeenCalledExactlyOnceWith(id, service.taskDraft(id)?.id)
      } else {
        expect(start).not.toHaveBeenCalled()
      }
    }
  )

  it('keeps tasks pending for incomplete conclusions and finishes when an answer arrives later', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    const task = reserveTask(id)
    await begin(id)
    reports.set(id, 'needs_input')
    idle.add(id)
    await service.tick()
    expect(service.pending(id)?.status).toBe('completed')
    expect(tasks.get(task.id)?.status).toBe('pending')
    service.reportSaved(id, 'answered')
    expect(tasks.get(task.id)?.status).toBe('done')
  })

  it.each(['cancelled', 'retryable', 'exited', 'uncertain'])('settles a precreated task according to the run result (%s)', async (variant) => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    const task = reserveTask(id)
    if (variant === 'cancelled' || variant === 'retryable') {
      service.failure(id, 'request-failed', 'network unavailable')
      if (variant === 'cancelled') service.cancel(id)
    } else {
      await begin(id)
      if (variant === 'exited') edit(id, { sessionId: null })
      else receipts.set(id, 'uncertain')
    }
    await service.tick()
    expect(tasks.get(task.id)?.status).toBe(variant === 'cancelled' || variant === 'exited' ? 'abandoned' : 'pending')
  })

  it('returns task creation errors to the active investigation so it can correct them', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', model: 'missing-model', repos: [{ path: '/api' }] }
    createTask.mockRejectedValueOnce(new Error('Model unavailable'))
    await expect(service.createTask(id, proposal)).rejects.toThrow('Model unavailable')
    const corrected = { ...proposal, model: 'available-model' }
    await expect(service.createTask(id, corrected)).resolves.toMatchObject({ title: 'Fix API' })
    expect(createTask).toHaveBeenLastCalledWith(corrected, expect.objectContaining({ id }))
    service.takeover(id)
    await expect(service.createTask(id, corrected)).rejects.toThrow()
    expect(createTask).toHaveBeenCalledTimes(2)
  })

  it('keeps the latest draft across restart and consumes it only when its task is created', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: issue('D-2').url }
    edit(id, { source })
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
    await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft' })
    expect(service.taskDraft(id)).toBeNull()

    service.takeover(id)
    await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft' })
    const previous = service.taskDraft(id)!
    await service.proposeTask(id, { ...proposal, details: 'Repair, test and document.' })
    const current = service.taskDraft(id)!
    expect(current.id).not.toBe(previous.id)
    expect(createTask).not.toHaveBeenCalled()
    expect(tasks.list()).toEqual([])

    await service.stop()
    store = new SourceInvestigationStore(path.join(dir, 'core.db'))
    makeService()
    expect(service.taskDraft(id)).toEqual(current)
    expect(() => tasks.create(previous.task.title, { source }, service.draftLink(id, previous.id))).toThrow('任务草稿已更新')
    expect(tasks.list()).toEqual([])
    const chats = new ConversationStore(path.join(dir, 'core.db'))
    chats.create('cursor', '/project', ['/project'], id, {}, null, null, null, null, { source, title: 'Bug D-2', automaticId: id })
    chats.close()
    const saved = tasks.create(current.task.title, { source, details: current.task.details }, service.draftLink(id, current.id))
    expect(saved).toMatchObject({ id: current.id, source, details: current.task.details, status: 'pending', sourceInvestigationConversationId: id, conversationId: null })
    expect(service.taskDraft(id)).toBeNull()
  })

  it('offers the repair draft when the investigation finishes and keeps it through completion', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    const source = { provider: 'demo', instance: 'default', name: 'Demo', key: 'D-2', url: issue('D-2').url }
    await begin(id)
    edit(id, { source })
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
    await expect(service.proposeTask(id, proposal)).resolves.toEqual({ kind: 'draft' })
    expect(service.taskDraft(id)).toBeNull()

    idle.add(id)
    edit(id, { chat: { turn: 'idle' } })
    await service.tick()
    const draft = service.taskDraft(id)!
    expect(draft.task).toEqual(proposal)
    expect(tasks.list()).toEqual([])
    expect(createTask).not.toHaveBeenCalled()

    const chats = new ConversationStore(path.join(dir, 'core.db'))
    chats.create('cursor', '/project', ['/project'], id, {}, null, null, null, null, { source, title: 'Bug D-2', automaticId: id })
    chats.close()
    const task = tasks.create(proposal.title, { source }, service.draftLink(id, draft.id))
    expect(task).toMatchObject({ id: draft.id, sourceInvestigationConversationId: id, conversationId: null })
    expect(service.taskDraft(id)).toBeNull()
  })

  it('opens no task where the source does not allow it', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    await expect(service.createTask(id, { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] })).rejects.toThrow('不允许新建任务')
    expect(createTask).not.toHaveBeenCalled()
  })

  it('baselines raw existing issues, discovers once, and never recreates a deleted conversation', async () => {
    await service.save('demo', 'default', enabled)
    expect(store.seen('demo-account', 'D-1')).toBe(true)
    expect(launched).toHaveLength(0)
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
    const run = launched[0]!
    expect(run.config).toMatchObject({ agent: 'cursor', model: 'model', effort: 'high', note: enabled.note })
    await discover('D-1', 'D-2')
    expect(store.runs()).toHaveLength(1)
    conversations.delete(run.id)
    await service.tick()
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
    expect(store.run(run.id)?.status).toBe('cancelled')
  })

  it('runs in the permission mode picked, on an agent with no read-only mode too', async () => {
    await service.save('demo', 'default', { ...enabled, agent: 'antigravity', permissionMode: 'bypass' })
    await discover('D-1', 'D-2')
    expect(launched[0]?.config).toMatchObject({ agent: 'antigravity', permissionMode: 'bypass' })
    expect(investigationPermission('claude', 'bypass')).toBe('bypass')
    expect(investigationPermission('claude', undefined)).toBe('plan')
  })

  it('does not baseline a failed sync and ignores imported, dismissed and manually investigated discoveries', async () => {
    snapshots.set('demo/default', { ...snapshot(), healthy: false })
    await service.save('demo', 'default', enabled)
    service.accept(snapshot())
    expect(service.info('demo', 'default').summary.baselineReady).toBe(false)
    snapshots.set('demo/default', { ...snapshot(), healthy: true })
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(0)
    snapshots.set('demo/default', { ...snapshot(), handled: new Set(['D-3', 'D-4', 'D-5']) })
    await discover('D-1', 'D-2', 'D-3', 'D-4', 'D-5', 'D-6')
    expect(store.runs().filter((run) => run.status === 'skipped')).toHaveLength(3)
    expect(launched.map((run) => run.key)).toEqual(['D-6'])
  })

  it('holds one active slot, releases it for user input, and retains normal Agent capacity', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2', 'D-3', 'D-4')
    expect(launched).toHaveLength(1)
    const first = launched[0]!
    await begin(first.id)
    await service.tick()
    expect(launched).toHaveLength(1)
    edit(first.id, { chat: { turn: 'awaiting' } })
    capacity = false
    await service.tick()
    expect(store.run(first.id)?.status).toBe('waiting-user')
    expect(launched).toHaveLength(1)
    capacity = true
    await service.tick()
    expect(launched).toHaveLength(2)
    service.takeover(first.id)
    expect(store.run(first.id)?.status).toBe('handed-over')
    expect(service.owns(first.id)).toBe(false)
  })

  it('goes on after an approval, so the coordinator can still propose a task', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    const request = { requestId: 'r1', kind: 'approval' as const, tool: 'Bash', title: 'gh issue view 26', decisions: ['allow' as const, 'deny' as const], open: 1 }
    edit(id, { chat: { turn: 'awaiting', request } })
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
    service.answered(id)
    expect(store.run(id)?.status).toBe('waiting-user')
    edit(id, { chat: { turn: 'running' } })
    service.answered(id)
    expect(store.run(id)).toMatchObject({ status: 'running', reason: null })
    const proposal: SourceTaskProposal = { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] }
    await expect(service.createTask(id, proposal)).resolves.toBeTruthy()
    idle.add(id); edit(id, { chat: { turn: 'idle' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('completed')
  })

  it('takes the coordinator report before a pass has seen the answer, and finishes a denied request', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await discover('D-1', 'D-2', 'D-3')
    const [first] = launched
    await begin(first!.id)
    edit(first!.id, { chat: { turn: 'awaiting' } })
    await service.tick()
    edit(first!.id, { chat: { turn: 'running' } })
    await expect(service.createTask(first!.id, { title: 'Fix API', details: 'Repair and test.', agent: 'claude', repos: [{ path: '/api' }] })).resolves.toBeTruthy()
    expect(store.run(first!.id)?.status).toBe('running')
    // Denied: the agent ends its turn reporting it is blocked, which completes rather than hands over.
    edit(first!.id, { chat: { turn: 'awaiting' } })
    await service.tick()
    idle.add(first!.id); edit(first!.id, { chat: { turn: 'idle' } })
    await service.tick()
    expect(store.run(first!.id)?.status).toBe('completed')
  })

  it('resumes an answered run after a restart, but not one whose automation was turned off', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    edit(id, { chat: { turn: 'awaiting' } })
    await service.tick()
    edit(id, { chat: { turn: 'running' } })
    service.suspend(); makeService(); service.reconciled()
    await service.tick()
    expect(store.run(id)?.status).toBe('running')
    edit(id, { chat: { turn: 'awaiting' } })
    await service.tick()
    await service.save('demo', 'default', { ...enabled, enabled: false })
    edit(id, { chat: { turn: 'running' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
  })

  it('uses the configured approval mode and preserves legacy read-only sessions', async () => {
    const autoFix = { enabled: true }
    await service.save('demo', 'default', { ...enabled, autoFix })
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    expect(service.unattended(id)).toEqual({ permission: 'readOnly' })
    edit(id, { workspaceReadOnly: true })
    expect(service.unattended(id)).toMatchObject({ mode: 'acceptEdits', reads: 'only' })
    edit(id, { workspaceReadOnly: false })
    await begin(id)
    edit(id, { chat: { turn: 'awaiting' } })
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
    expect(service.unattended(id)).toEqual({ permission: 'readOnly' })
    service.takeover(id)
    expect(service.unattended(id)).toBeNull()
    await service.save('demo', 'default', { ...enabled, permissionMode: 'bypass', autoFix: { ...autoFix, enabled: false } })
    await discover('D-1', 'D-2', 'D-3')
    await service.tick()
    expect(service.unattended(launched[1]!.id)).toEqual({ mode: 'bypass', permission: 'bypass' })
  })

  it('goes on after a retried usage limit, and hands over once the user stops the agent', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    service.waiting(id, 'quota-exhausted')
    await service.tick()
    expect(store.run(id)?.status).toBe('waiting-user')
    service.answered(id)
    expect(store.run(id)?.status).toBe('running')
    service.takeover(id, 'user-stopped')
    expect(store.run(id)).toMatchObject({ status: 'handed-over', reason: 'user-stopped' })
    service.answered(id)
    expect(store.run(id)?.status).toBe('handed-over')
  })

  it('limits new conversations per local calendar day and waits for late images', async () => {
    await service.save('demo', 'default', { ...enabled, dailyLimit: 1 })
    await discover('D-1', 'D-2', 'D-3')
    const first = launched[0]!
    await begin(first.id)
    idle.add(first.id)
    service.images(first.id, true)
    await service.tick()
    expect(store.run(first.id)?.status).toBe('running')
    service.images(first.id, false)
    await service.tick()
    expect(store.run(first.id)?.status).toBe('completed')
    expect(launched).toHaveLength(1)
    expect(service.info('demo', 'default').summary).toMatchObject({ today: 1, queued: 1, reason: 'daily-limit' })
    clock = service.info('demo', 'default').summary.resetsAt
    await service.tick()
    expect(launched).toHaveLength(2)
  })

  it('persists the baseline and original instructions, recovering the same conversation after restart', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const run = launched[0]!
    await service.stop()
    store = new SourceInvestigationStore(path.join(dir, 'core.db'))
    edit(run.id, { preparing: { step: 'issue', error: 'interrupted', reason: 'investigation-interrupted' } })
    makeService(); service.reconciled(); await service.tick()
    expect(store.run(run.id)?.status).toBe('retry-wait')
    clock = store.run(run.id)?.retryAt ?? clock
    await service.tick()
    expect(retried).toHaveLength(1)
    expect(retried[0]?.id).toBe(run.id)
    expect(retried[0]?.config?.note).toBe(enabled.note)
    expect(launched).toHaveLength(1)
    expect(service.info('demo', 'default').summary.today).toBe(1)
  })

  it('backs off preparation failures and caps retries without creating another conversation', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    for (const delay of [60_000, 5 * 60_000, 15 * 60_000]) {
      const failedAt = clock
      service.failure(id, 'source-request-failed', 'network')
      expect(store.run(id)?.retryAt).toBe(failedAt + delay)
      clock = failedAt + delay
      await service.tick()
    }
    service.failure(id, 'source-request-failed', 'network')
    expect(store.run(id)).toMatchObject({ status: 'failed', canRetry: true, attempts: 4 })
    expect(launched).toHaveLength(1)
    expect(retried).toHaveLength(3)
    service.retry(id); await service.tick()
    expect(retried).toHaveLength(4)
    expect(service.info('demo', 'default').summary.today).toBe(1)
  })

  it('never resubmits an uncertain or already submitted opening instruction', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    edit(id, { preparing: null, sessionId: 'live', chat: { turn: 'idle' } })
    receipts.set(id, 'uncertain')
    await service.tick()
    expect(store.run(id)).toMatchObject({ status: 'failed', reason: 'delivery-uncertain', canRetry: false })
    expect(() => service.retry(id)).toThrow()
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
  })

  it('rebaselines changed queries and re-enabled settings while retaining historical deduplication', async () => {
    await service.save('demo', 'default', enabled)
    capacity = false
    await discover('D-1', 'D-2')
    expect(store.runs()[0]?.status).toBe('queued')
    service.reset('demo', 'default')
    snapshots.set('demo/default', { ...snapshot(), scope: 'new-query' })
    await discover('D-1', 'D-2', 'D-3')
    expect(store.runs()).toHaveLength(1)
    expect(store.runs()[0]?.status).toBe('cancelled')
    await service.save('demo', 'default', { ...enabled, enabled: false })
    await discover('D-1', 'D-2', 'D-3', 'D-4')
    await service.save('demo', 'default', enabled)
    capacity = true
    await discover('D-1', 'D-2', 'D-3', 'D-4', 'D-5')
    expect(launched.map((run) => run.key)).toEqual(['D-5'])
  })

  it('separates identical issue keys belonging to different source accounts', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const first = launched[0]!
    await begin(first.id); idle.add(first.id); await service.tick()
    snapshots.set('demo/default', { ...snapshot(), binding: 'other-account', issues: [issue('D-1')] })
    service.accept(snapshot()); await service.tick()
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(2)
    expect(launched[0]?.binding).not.toBe(launched[1]?.binding)
  })

  it('rolls back discovery and queued work together when persistence fails', async () => {
    await service.save('demo', 'default', enabled)
    const spy = vi.spyOn(store, 'saveRun').mockImplementationOnce(() => { throw new Error('disk full') })
    await discover('D-1', 'D-2')
    expect(store.seen('demo-account', 'D-2')).toBe(false)
    expect(store.runs()).toHaveLength(0)
    expect(service.info('demo', 'default').summary.reason).toBe('storage-failed')
    spy.mockRestore()
    await discover('D-1', 'D-2')
    expect(launched).toHaveLength(1)
  })

  it('round-robins source instances and preserves cancelled keys', async () => {
    await service.save('demo', 'default', enabled)
    snapshots.set('other/default', { ...snapshot(), provider: 'other', binding: 'other' })
    await service.save('other', 'default', enabled)
    capacity = false
    await discover('D-1', 'D-2', 'D-3')
    const other = snapshots.get('other/default')!
    snapshots.set('other/default', { ...other, issues: [issue('D-1'), issue('D-2')] })
    service.accept(snapshots.get('other/default')!); await service.tick()
    const queued = store.runs('demo', 'default')[0]!
    service.cancel(queued.id)
    capacity = true; await service.tick()
    const first = launched[0]!
    await begin(first.id); idle.add(first.id); await service.tick()
    expect(launched.map((run) => run.provider)).toEqual(['demo', 'other'])
    await discover('D-1', 'D-2', 'D-3')
    expect(store.run(queued.id)?.status).toBe('cancelled')
  })

  it.each(['cancel', 'disable'])('does not resurrect queued work %s while asynchronous validation is running', async (action) => {
    await service.save('demo', 'default', enabled)
    capacity = false
    await discover('D-1', 'D-2')
    let release = () => {}
    validation = new Promise<void>((resolve) => { release = resolve })
    capacity = true
    const starting = service.tick()
    await Promise.resolve()
    if (action === 'cancel') service.cancel(store.runs()[0]!.id)
    else await service.save('demo', 'default', { ...enabled, enabled: false })
    release()
    await starting
    expect(launched).toHaveLength(0)
    expect(store.runs()[0]?.status).toBe('cancelled')
  })

  it('keeps a renamed key bound to its original run across retries and later syncs', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    service.canonical(id, 'D-20')
    service.canonical(id, 'D-20')
    expect(service.issue('demo', 'default', 'D-20')?.id).toBe(id)
    await discover('D-1', 'D-20')
    expect(store.runs()).toHaveLength(1)
  })

  it('removes deleted waiting conversations from history links without rediscovering them', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    edit(id, { chat: { turn: 'awaiting' } }); await service.tick()
    conversations.delete(id); service.deleted(id)
    await discover('D-1', 'D-2')
    expect(store.run(id)).toMatchObject({ status: 'cancelled', conversationId: null, reason: 'conversation-deleted' })
    expect(launched).toHaveLength(1)
  })

  it('recovers an attached process with no opening receipt while ignoring live preparation gaps', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    service.preparation(id, true)
    edit(id, { preparing: null, sessionId: 'attached', chat: { turn: 'idle' } })
    await service.tick()
    expect(retried).toHaveLength(0)
    service.preparation(id, false)
    await service.tick()
    expect(retried).toHaveLength(1)
    expect(launched).toHaveLength(1)
  })

  it('recovers interrupted late image downloads without resubmitting the initial instruction', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2')
    const id = launched[0]!.id
    await begin(id)
    service.images(id, true)
    idle.add(id)
    await service.stop()
    store = new SourceInvestigationStore(path.join(dir, 'core.db'))
    makeService(); service.reconciled(); await service.tick()
    expect(recoveredImages).toEqual([id])
    expect(launched).toHaveLength(1)
    expect(retried).toHaveLength(0)
    expect(store.run(id)).toMatchObject({ status: 'completed', imagesPending: false })
  })

  it('pauses the source after expired credentials instead of creating a failed conversation for every queued issue', async () => {
    await service.save('demo', 'default', enabled)
    await discover('D-1', 'D-2', 'D-3')
    service.failure(launched[0]!.id, 'source-auth-failed', 'Sign in again')
    await service.tick()
    expect(launched).toHaveLength(1)
    expect(service.info('demo', 'default').summary.reason).toBe('source-auth-failed')
    await discover('D-1', 'D-2', 'D-3')
    expect(launched).toHaveLength(2)
  })
})
