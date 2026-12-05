import { DelegationDeliveryService } from './delegation-delivery-service'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialStore } from './credential-store'
import { ModelProviderStore } from './model-providers'
import { delegationWritingMessage, ModelProvider, withoutDelegationWritingNote, type AgentKind, type AgentProfile, type AgentUsage } from '@antumi/protocol'
import { AgentProfileService, delegatedMode, readyAgents, type ReadyAgent } from './agent-profile-service'
import { AgentProfileStore } from './agent-profile-store'
import { TaskStore } from './task-store'
import { ConversationStore } from './conversation-store'
import { ConversationService } from './conversation-service'
import { ProjectRegistry } from './project-registry'
import { AttachmentStore } from './attachment-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { STEER_TIMING } from './chat-host'
import { antigravity } from './agents/antigravity/antigravity-adapter'

describe('reusable agent roles and delegated work', () => {
  let root: string
  let tasks: TaskStore
  let conversations: ConversationStore
  let projects: ProjectRegistry
  let daemon: ReturnType<typeof fakeChatDaemon>
  let chats: ConversationService
  let store: AgentProfileStore
  let profiles: AgentProfileService
  let delivery: DelegationDeliveryService
  const bindDelivery = () => {
    delivery = new DelegationDeliveryService(path.join(root, 'antumi.db'), chats)
    delivery.register(profiles.deliverySource()); delivery.tick()
  }
  let reviewer: AgentProfile
  let parentId: string
  let ready: ReadyAgent[]
  let disabled: AgentKind[]
  let usage: AgentUsage[]
  // Windows worktree preparation starts several Git processes under the suite's 30-second budget.
  const waitFor = async (check: () => boolean) => { await expect.poll(check, { timeout: process.platform === 'win32' ? 15_000 : 5000 }).toBe(true) }
  const complete = (sessionId: string, text = 'verified the change', failed = false) => {
    daemon.emit(sessionId, { type: 'assistant', uuid: `a-${sessionId}-${daemon.writes.length}`, message: { id: `m-${sessionId}-${daemon.writes.length}`, content: [{ type: 'text', text }] }, parent_tool_use_id: null })
    daemon.emit(sessionId, { type: 'result', subtype: failed ? 'error_during_execution' : 'success', is_error: failed, result: text, terminal_reason: failed ? 'error' : 'completed', duration_ms: 5 })
  }
  // What a session was sent, as text.
  const sent = (sessionId: string) => daemon.written(sessionId).flatMap((frame) => {
    const message = typeof frame === 'object' && frame !== null && Reflect.get(frame, 'type') === 'user' ? Reflect.get(frame, 'message') : null
    return message ? [String(Reflect.get(message, 'content'))] : []
  })
  // A command the agent runs on in the background after its turn, as a dev server does.
  const background = (sessionId: string, id: string, command: string) => {
    daemon.emit(sessionId, { type: 'assistant', uuid: `a-${id}`, message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }] }, parent_tool_use_id: null })
    daemon.emit(sessionId, { type: 'system', subtype: 'task_started', task_id: `task-${id}`, tool_use_id: id, task_type: 'local_bash', is_backgrounded: true })
  }
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-profiles-')))
    const db = path.join(root, 'antumi.db')
    tasks = new TaskStore(db); conversations = new ConversationStore(db); projects = new ProjectRegistry(db)
    daemon = fakeChatDaemon(); daemon.reply = () => {}
    chats = new ConversationService(conversations, daemon, path.join(root, 'sessions'), (event) => {
      if (event.type === 'changed' || event.type === 'chatItems') { profiles.tick(); delivery?.tick() }
    }, projects, new AttachmentStore(path.join(root, 'attachments')))
    store = new AgentProfileStore(db)
    ready = []; disabled = []; usage = []
    profiles = new AgentProfileService(store, chats, { profile: () => {}, call: () => delivery?.tick() }, undefined, undefined,
      { ready: () => ready, disabled: () => disabled, usage: () => usage })
    bindDelivery()
    chats.setSquadGuard((conversation, byUser) => profiles.guard(conversation, byUser))
    chats.setCallCleanup((id) => profiles.cancelForParent(id))
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 6 } }, () => { profiles.tick(); delivery?.tick() })
    daemon.deliver = (event) => {
      if (event.event === 'data') chats.handleData(event)
      else if (event.event === 'exit') chats.handleExit(event.sessionId, event.exitCode)
      else chats.handleStderr(event.sessionId, event.data)
    }
    reviewer = profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'readOnly', instructions: 'Find defects with evidence.' })
    const repo = path.join(root, 'project'); mkdirSync(repo)
    parentId = (await chats.create('claude', [repo], false, { permissionMode: 'ask' })).id
  })
  afterEach(async () => {
    await delivery.close(); await profiles.close(); projects.close(); conversations.close(); tasks.close()
    rmSync(root, { recursive: true, force: true })
  })
  it('sets an agent that answers from chat platforms apart from the user\'s own work', () => {
    const helper = profiles.save({ name: 'Slack helper', agent: 'claude', capability: 'develop', audience: 'channels', skills: [{ repo: 'r', skill: 's' }], mcpServers: ['mine'], callableProfiles: [reviewer.id] })
    // Entry points do not destroy the configuration used when local use is enabled.
    expect(helper).toMatchObject({ audience: 'channels', capability: 'develop', delegationMode: null, skills: [{ repo: 'r', skill: 's' }], mcpServers: ['mine'], callableProfiles: [reviewer.id] })
    expect(() => profiles.get(helper.id)).toThrow(expect.objectContaining({ reason: 'profile-for-channels' }))
    expect(profiles.available(parentId).map((profile) => profile.id)).not.toContain(helper.id)
    expect(() => profiles.save({ ...reviewer, callableProfiles: [helper.id] }, reviewer.id)).toThrow(expect.objectContaining({ reason: 'profile-for-channels' }))
    expect(profiles.save({ name: 'Codex helper', agent: 'codex', audience: 'channels' })).toMatchObject({ agent: 'codex', capability: 'readOnly', audience: 'channels' })
    expect(profiles.save({ name: 'Pi helper', agent: 'pi', audience: 'channels' })).toMatchObject({ agent: 'pi', capability: 'readOnly', audience: 'channels' })
    expect(() => profiles.save({ name: 'Cursor helper', agent: 'cursor', audience: 'channels' })).toThrow(expect.objectContaining({ reason: 'agent-no-lockdown' }))
  })

  it('does not cancel a later turn’s delegation when the scoped interrupt waited in the operation queue', async () => {
    const dispatch = profiles.dispatch(parentId, reviewer.id, 'next turn')
    let current = true
    const stale = profiles.cancelForParent(parentId, () => current)
    current = false
    const call = await dispatch
    await stale
    expect(store.call(call.id).state).not.toBe('cancelled')
    await profiles.cancelForParent(parentId)
    expect(store.call(call.id).state).toBe('cancelled')
  })

  it('finishes a cancellation it started but rechecks the turn before cancelling the next delegation', async () => {
    const first = await profiles.dispatch(parentId, reviewer.id, 'first')
    const second = await profiles.dispatch(parentId, reviewer.id, 'second')
    let current = true
    const patch = store.patchCall.bind(store)
    vi.spyOn(store, 'patchCall').mockImplementation((id, update) => {
      if (update.state === 'cancelled') current = false
      return patch(id, update)
    })
    await profiles.cancelForParent(parentId, () => current)
    expect([first, second].filter((call) => store.call(call.id).state === 'cancelled')).toHaveLength(1)
    await profiles.cancelForParent(parentId)
  })

  it.each(['gemini', 'kimi'] as const)('rejects unsupported read-only role saves for %s', (agent) => {
    const error = expect.objectContaining({ reason: 'agent-read-only-unsupported' })
    expect(() => profiles.save({ name: 'Reader', agent })).toThrow(error)
    expect(() => profiles.save({ ...reviewer, agent }, reviewer.id)).toThrow(error)
    expect(profiles.list()).toEqual([reviewer])
  })

  it('allows saving and dispatching a read-only Antigravity role in ask mode', async () => {
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 6, antigravity: 0 } }, () => { profiles.tick(); delivery?.tick() })
    const antiReader = profiles.save({ name: 'Antigravity reader', agent: 'antigravity', capability: 'readOnly' })
    expect(antiReader).toMatchObject({ agent: 'antigravity', capability: 'readOnly' })
    const call = await profiles.dispatch(parentId, antiReader.id, 'Inspect the repository')
    expect(call).toMatchObject({ state: 'queued', readOnly: true, permissionMode: 'ask', profile: { agent: 'antigravity', capability: 'readOnly' } })
    await profiles.cancelForParent(parentId)
  })

  it('rejects read-only delegation to an unsupported developer or legacy read-only role before queuing', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'gemini', capability: 'develop' })
    const legacy = store.save({ name: 'Legacy', agent: 'gemini', capability: 'readOnly' })
    await expect(profiles.dispatch(parentId, legacy.id, 'Inspect')).rejects.toMatchObject({
      reason: 'agent-read-only-unsupported', message: expect.stringContaining('请修改「Legacy」的外部智能体或将其切换为开发测试')
    })
    conversations.setWorkspaceReadOnly(parentId, true)
    await expect(profiles.dispatch(parentId, developer.id, 'Inspect')).rejects.toMatchObject({
      reason: 'agent-read-only-unsupported', message: expect.stringContaining('当前会话只能委派支持只读的智能体')
    })
    expect(profiles.calls(parentId)).toEqual([])
  })

  it('saves and dispatches an Antigravity developer with a non-default model and its effort', async () => {
    const probe = vi.spyOn(antigravity, 'catalog').mockResolvedValue({ models: [
      { id: 'flash', label: 'Flash', description: null, efforts: ['low', 'medium', 'high'], isDefault: true },
      { id: 'neon', label: 'Neon', description: null, efforts: ['low', 'medium', 'high', 'xhigh'], isDefault: false }
    ] })
    try {
      await chats.send(parentId, 'Wait for delegated work')
      const developer = profiles.save({ name: 'Antigravity developer', agent: 'antigravity', capability: 'develop', delegationMode: 'acceptEdits', model: 'neon', effort: 'xhigh' })
      expect(profiles.get(developer.id)).toMatchObject({ model: 'neon', effort: 'xhigh' })
      const call = await profiles.dispatch(parentId, developer.id, 'Implement the change')
      expect(call).toMatchObject({ state: 'queued', permissionMode: 'acceptEdits', readOnly: false, profile: { capability: 'develop', model: 'neon', effort: 'xhigh' } })
      expect(probe).toHaveBeenCalledTimes(1)
      await profiles.cancelForParent(parentId)
    } finally { probe.mockRestore() }
  })

  it('uses one configured role locally and on channels without discarding local capabilities', async () => {
    const role = profiles.save({ name: 'Both', agent: 'claude', audience: 'both', capability: 'develop', skills: [{ repo: 'r', skill: 's' }], mcpServers: ['mine'], callableProfiles: [reviewer.id] })
    profiles.setChannelGuard((id) => id === role.id)
    expect(profiles.get(role.id)).toEqual(role)
    expect(profiles.available(parentId).map((profile) => profile.id)).toContain(role.id)
    const call = await profiles.dispatch(parentId, role.id, 'Implement feature')
    expect(call.profile.skills).toEqual(role.skills)
    const channelOnly = profiles.save({ ...role, audience: 'channels' }, role.id)
    expect(channelOnly.skills).toEqual(role.skills)
    const restored = profiles.save({ ...channelOnly, audience: 'both' }, role.id)
    expect(restored).toMatchObject({ capability: 'develop', mcpServers: ['mine'], callableProfiles: [reviewer.id] })
    expect(() => profiles.save({ ...restored, audience: 'user' }, role.id)).toThrow(expect.objectContaining({ reason: 'profile-has-channels' }))
  })

  it('keeps an agent with a channel answering from chat platforms, and out of the archive', () => {
    const helper = profiles.save({ name: 'Slack helper', agent: 'claude', audience: 'channels' })
    profiles.setChannelGuard((id) => id === helper.id)
    expect(() => profiles.save({ ...helper, audience: 'user' }, helper.id)).toThrow(expect.objectContaining({ reason: 'profile-has-channels' }))
    // A client from before audiences leaves it out, which must not take the agent off its platform.
    const { audience: _audience, ...old } = helper
    expect(() => profiles.save(old, helper.id)).toThrow(expect.objectContaining({ reason: 'profile-has-channels' }))
    expect(() => profiles.archive(helper.id, true)).toThrow(expect.objectContaining({ reason: 'profile-has-channels' }))
    expect(profiles.save({ ...helper, instructions: 'Answer in one line.' }, helper.id).instructions).toBe('Answer in one line.')
    profiles.setChannelGuard(() => false)
    expect(profiles.save({ ...helper, audience: 'user' }, helper.id).audience).toBe('user')
  })

  it('freezes role configuration, isolates history, hides the child and returns the result once', async () => {
    await chats.send(parentId, 'Implement a feature')
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the changed files', 'review-1')
    profiles.save({ ...reviewer, instructions: 'New instructions' }, reviewer.id)
    complete(chats.get(parentId).sessionId!, 'delegated')
    await waitFor(() => store.call(call.id).state === 'running')
    const child = chats.get(call.conversationId)
    expect(child).toMatchObject({ parentConversationId: parentId, agentCallId: call.id, workspaceReadOnly: true, profile: { instructions: reviewer.instructions } })
    expect(chats.list().map((item) => item.id)).toEqual([parentId])
    const spawn = daemon.spawns.at(-1)!
    expect(spawn.args.join(' ')).toContain(reviewer.instructions)
    expect(chats.messages(child.id).some((message) => message.text === 'Implement a feature')).toBe(false)
    complete(child.sessionId!, 'Found a missing timeout')
    await waitFor(() => store.call(call.id).delivered)
    expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Found a missing timeout' })
    expect(chats.get(child.id).sessionId).toBeNull()
    await profiles.reconcile()
    expect(chats.messages(parentId).filter((message) => message.text.includes('Found a missing timeout'))).toHaveLength(1)
    expect(await profiles.dispatch(parentId, reviewer.id, 'Review the changed files', 'review-1')).toMatchObject({ id: call.id })
  })
  it('limits role callers, refuses nested dispatch and caps a planning caller to read-only', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    conversations.setWorkspaceReadOnly(parentId, true)
    const call = await profiles.dispatch(parentId, developer.id, 'Analyze the implementation')
    expect(call.readOnly).toBe(true)
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId).workspaceReadOnly).toBe(true)
    await expect(profiles.dispatch(call.conversationId, reviewer.id, 'Nested work')).rejects.toMatchObject({ reason: 'agent-call-unavailable' })
    conversations.setProfile(parentId, profiles.save({ name: 'Restricted', agent: 'claude', callableProfiles: [] }))
    expect(profiles.available(parentId)).toEqual([])
    await expect(profiles.dispatch(parentId, reviewer.id, 'Not allowed')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
  })
  it('calls a ready agent without a profile, read-only unless asked, never from a profile caller', async () => {
    ready = [{ agent: 'claude', modelProvider: null }]
    expect(profiles.targets(parentId)).toEqual([
      { profileId: reviewer.id, name: 'Reviewer', description: '', agent: 'claude', capability: 'readOnly', readOnly: true, quota: { state: 'unknown', window: null, stale: false } },
      { profileId: null, name: 'Claude Code', description: '', agent: 'claude', capability: null, readOnly: true, quota: { state: 'unknown', window: null, stale: false }, modelProvider: null }
    ])
    const call = await profiles.dispatch(parentId, { agent: 'claude' }, 'Look into the failure', 'direct-1')
    expect(call).toMatchObject({ readOnly: true, profile: { agent: 'claude', name: 'Claude Code', instructions: '', capability: 'readOnly', modelProvider: null } })
    expect(profiles.list().some((profile) => profile.id === call.profile.id)).toBe(false)
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId)).toMatchObject({ parentConversationId: parentId, agentCallId: call.id, workspaceReadOnly: true })
    expect(await profiles.dispatch(parentId, { agent: 'claude' }, 'Look into the failure', 'direct-1')).toMatchObject({ id: call.id })
    await expect(profiles.dispatch(parentId, reviewer.id, 'Look into the failure', 'direct-1')).rejects.toMatchObject({ reason: 'invalid-params' })
    await expect(profiles.dispatch(parentId, { agent: 'codex' }, 'Not ready')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
    await profiles.cancelForParent(parentId)
    expect(await profiles.dispatch(parentId, { agent: 'claude', capability: 'develop' }, 'Fix it')).toMatchObject({ readOnly: false, permissionMode: 'ask' })
    await profiles.cancelForParent(parentId)
    conversations.setProfile(parentId, profiles.save({ name: 'Restricted', agent: 'claude', callableProfiles: [] }))
    expect(profiles.targets(parentId).filter((target) => target.profileId === null)).toEqual([])
    await expect(profiles.dispatch(parentId, { agent: 'claude' }, 'Not allowed')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
  })
  it('asks for develop from an agent that cannot work read-only', async () => {
    ready = [{ agent: 'gemini', modelProvider: null }]
    expect(profiles.targets(parentId).at(-1)).toMatchObject({ profileId: null, name: 'Gemini CLI', readOnly: false })
    await expect(profiles.dispatch(parentId, { agent: 'gemini' }, 'Read only')).rejects.toMatchObject({ reason: 'invalid-params' })
  })
  it('offers the agents that can start, on the provider that serves them where not signed in', () => {
    const tool = (name: 'claude' | 'codex' | 'cursor', fields: object) => ({ tool: name, status: 'ok' as const, version: '1.0.0', path: `/bin/${name}`, signedIn: false, ...fields })
    const environment = { checks: [tool('claude', {}), tool('codex', { signedIn: true }), tool('cursor', { status: 'missing' })], checkedAt: 0, searchPath: [] }
    const provider = ModelProvider.parse({ id: 'test', name: 'Test', preset: 'custom', anthropic: { baseUrl: 'https://api.example.com', auth: 'api_key', env: {} }, openai: null, models: [{ id: 'model', label: null, contextWindow: null, maxOutput: null, efforts: [] }], defaultModel: 'model', smallModel: 'model', agents: ['claude'], hasKey: true, revision: 0, createdAt: 0, updatedAt: 0 })
    expect(readyAgents(null, [], [])).toEqual([])
    expect(readyAgents(environment, [], [])).toEqual([{ agent: 'codex', modelProvider: null }])
    expect(readyAgents(environment, [provider], [])).toEqual([{ agent: 'claude', modelProvider: 'test' }, { agent: 'codex', modelProvider: null }])
    expect(readyAgents(environment, [provider], ['codex'])).toEqual([{ agent: 'claude', modelProvider: 'test' }])
  })
  it('delegates to nothing on an agent the user turned off', async () => {
    disabled = ['claude']
    expect(profiles.targets(parentId)).toEqual([])
    await expect(profiles.dispatch(parentId, reviewer.id, 'Review it')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
  })
  it('offers the same targets before and after a conversation is created', () => {
    ready = [{ agent: 'claude', modelProvider: null }, { agent: 'codex', modelProvider: 'test' }]
    const archived = profiles.save({ name: 'Archived', agent: 'claude' })
    profiles.archive(archived.id, true)
    profiles.save({ name: 'Channel only', agent: 'claude', audience: 'channels' })
    const before = conversations.list().length
    expect(profiles.draftTargets()).toEqual(profiles.targets(parentId))
    expect(profiles.draftTargets().map((target) => target.name)).toEqual(['Reviewer', 'Claude Code', 'Codex'])
    disabled = ['claude']
    ready = [{ agent: 'codex', modelProvider: 'test' }]
    expect(profiles.draftTargets().map((target) => target.name)).toEqual(['Codex'])
    expect(conversations.list()).toHaveLength(before)
  })
  it('applies a draft profile allow-list and hides direct agents and itself', () => {
    ready = [{ agent: 'claude', modelProvider: null }]
    const caller = profiles.save({ name: 'Coordinator', agent: 'claude', callableProfiles: [reviewer.id] })
    conversations.setProfile(parentId, caller)
    expect(profiles.draftTargets(caller.id)).toEqual(profiles.targets(parentId))
    expect(profiles.draftTargets(caller.id).map((target) => target.profileId)).toEqual([reviewer.id])
    profiles.save({ ...caller, callableProfiles: [] }, caller.id)
    expect(profiles.draftTargets(caller.id)).toEqual([])
    profiles.archive(caller.id, true)
    expect(() => profiles.draftTargets(caller.id)).toThrow(expect.objectContaining({ reason: 'profile-archived' }))
  })
  it('honors a direct delegation provider instead of its default native quota', async () => {
    const credentials = new CredentialStore(path.join(root, 'credentials.json'))
    await credentials.load()
    const providers = new ModelProviderStore(path.join(root, 'model-providers.json'), credentials)
    await providers.load()
    chats.setModelProviders(providers)
    const provider = await providers.save({
      id: null, name: 'Delegation gateway', preset: 'custom', agents: ['claude'], apiKey: 'delegation-key',
      anthropic: { baseUrl: 'http://127.0.0.1:4000', auth: 'auth_token', env: {} }, openai: null,
      models: [{ id: 'delegate-model', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: 'delegate-model', smallModel: 'delegate-model'
    })
    ready = [{ agent: 'claude', modelProvider: null }]
    usage = [{ agent: 'claude', status: 'ok', plan: null, error: null, updatedAt: Date.now(), resetCredits: null,
      windows: [{ kind: 'session', model: null, usedPercent: 100, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 }] }]
    const call = await profiles.dispatch(parentId, { agent: 'claude', modelProvider: provider.id, model: 'delegate-model' }, 'Inspect the module')
    expect(call.profile.modelProvider).toBe(provider.id)
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId).modelProvider).toBe(provider.id)
    expect(daemon.spawns.at(-1)?.env?.ANTHROPIC_AUTH_TOKEN).toBe('delegation-key')
  })

  it('shows each target\'s quota and refuses one whose quota is used up', async () => {
    const resetsAt = Date.now() + 3_600_000
    const reading = (usedPercent: number, model: string | null = null): AgentUsage => ({ agent: 'claude', status: 'ok', plan: null, error: null, updatedAt: Date.now(), resetCredits: null,
      windows: [{ kind: 'session', model, usedPercent, windowMinutes: 300, resetsAt }] })
    ready = [{ agent: 'claude', modelProvider: null }, { agent: 'codex', modelProvider: 'test' }]
    usage = [reading(40)]
    expect(profiles.targets(parentId).map((target) => [target.name, target.quota.state, target.quota.window?.usedPercent ?? null])).toEqual([
      ['Reviewer', 'ok', 40], ['Claude Code', 'ok', 40], ['Codex', 'provider', null]
    ])
    usage = [reading(100)]
    await expect(profiles.dispatch(parentId, reviewer.id, 'Review it')).rejects.toMatchObject({ reason: 'agent-quota-exhausted' })
    await expect(profiles.dispatch(parentId, { agent: 'claude' }, 'Look into it')).rejects.toMatchObject({ reason: 'agent-quota-exhausted' })
    expect((await profiles.dispatch(parentId, { agent: 'codex' }, 'Look into it')).profile.modelProvider).toBe('test')
    // A cap on one model stops only a call that runs on it.
    usage = [reading(100, 'opus')]
    expect((await profiles.dispatch(parentId, { agent: 'claude', model: 'sonnet' }, 'Look into it')).state).toBe('queued')
    await expect(profiles.dispatch(parentId, { agent: 'claude', model: 'opus' }, 'Look into it')).rejects.toMatchObject({ reason: 'agent-quota-exhausted' })
  })
  it('lets a developing member work in the caller\'s mode, all-allowed included', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    expect((await profiles.dispatch(parentId, developer.id, 'Ask first')).permissionMode).toBe('ask')
    await profiles.cancelForParent(parentId)
    const repo = chats.get(parentId).projectPaths
    const trusted = (await chats.create('claude', repo, true, { permissionMode: 'bypass' })).id
    const call = await profiles.dispatch(trusted, developer.id, 'Implement it')
    expect(call).toMatchObject({ permissionMode: 'bypass', readOnly: false })
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId).chatOptions?.permissionMode).toBe('bypass')
    expect(chats.allowsBypass(call.conversationId)).toBe(true)
  })
  it('holds a read-only member to reading by its instructions, in the caller\'s mode with nothing fenced', async () => {
    const trusted = (await chats.create('claude', chats.get(parentId).projectPaths, true, { permissionMode: 'bypass' })).id
    const call = await profiles.dispatch(trusted, reviewer.id, 'Only read')
    expect(call).toMatchObject({ permissionMode: 'bypass', readOnly: true, readOnlyByInstruction: true })
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId)).toMatchObject({ workspaceReadOnly: true, readOnlyByInstruction: true, chatOptions: { permissionMode: 'bypass' } })
    const spawn = daemon.spawns.at(-1)!
    expect(spawn.args).toContain('--allow-dangerously-skip-permissions')
    expect(spawn.args).not.toContain('--disallowedTools')
    expect(JSON.stringify(daemon.written(chats.get(call.conversationId).sessionId!))).toContain('这次只读')
  })
  it('fences a member of a caller that only reads in its agent\'s read-only mode', async () => {
    const planning = (await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'plan' })).id
    const call = await profiles.dispatch(planning, reviewer.id, 'Only read')
    expect(call).toMatchObject({ permissionMode: 'ask', readOnly: true })
    expect(call.readOnlyByInstruction).toBeUndefined()
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId)).toMatchObject({ workspaceReadOnly: true, readOnlyByInstruction: false })
    expect(daemon.spawns.at(-1)!.args).toContain('--disallowedTools')
  })
  it('lets a developing member work in the mode its profile names, but never edit for a caller that may only read', async () => {
    const trusted = profiles.save({ name: 'Trusted', agent: 'claude', capability: 'develop', delegationMode: 'bypass' })
    const call = await profiles.dispatch(parentId, trusted.id, 'Implement it')
    expect(call).toMatchObject({ permissionMode: 'bypass', readOnly: false })
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.allowsBypass(call.conversationId)).toBe(true)
    await profiles.cancelForParent(parentId)
    const planning = (await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'plan' })).id
    expect(await profiles.dispatch(planning, trusted.id, 'Look first')).toMatchObject({ readOnly: true, permissionMode: 'ask' })
  })
  it('keeps no delegation mode on a read-only profile', () => {
    expect(profiles.save({ name: 'Reader', agent: 'claude', capability: 'readOnly', delegationMode: 'bypass' }).delegationMode).toBeNull()
  })
  it('runs one developer at a time, holds off what would reach the caller by itself and cancels without deleting files', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const first = await profiles.dispatch(parentId, developer.id, 'Implement part one')
    const second = await profiles.dispatch(parentId, developer.id, 'Implement part two')
    await waitFor(() => store.call(first.id).state === 'running')
    expect(store.call(second.id).state).toBe('queued')
    // Nothing reaches the caller of itself while the member edits its directories.
    await expect(chats.send(parentId, 'Edit the same files')).rejects.toMatchObject({ reason: 'agent-call-writing' })
    await chats.stop(parentId)
    await expect(chats.continue(parentId)).rejects.toMatchObject({ reason: 'agent-call-writing' })
    await profiles.cancelForParent(parentId)
    expect(profiles.calls(parentId).map((call) => call.state)).toEqual(['cancelled', 'cancelled'])
    expect(chats.get(first.conversationId).sessionId).toBeNull()
    expect(profiles.calls(parentId).every((call) => call.delivered)).toBe(true)
  })
  it('lets the user go on talking to the caller while a member edits, telling its agent to keep its hands off', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const first = await profiles.dispatch(parentId, developer.id, 'Implement part one')
    const second = await profiles.dispatch(parentId, developer.id, 'Implement part two')
    await waitFor(() => store.call(first.id).state === 'running')
    // Stopped or not, the user readies the caller and writes to it.
    await chats.stop(parentId)
    const repo = chats.get(parentId).projectPaths[0]!
    await chats.continue(parentId, undefined, undefined, false, true)
    await chats.send(parentId, 'Why split it in two?', [], false, false, 'asked', undefined, true)
    const session = chats.get(parentId).sessionId!
    const told = sent(session).at(-1) ?? ''
    expect(told).toBe(delegationWritingMessage([`Developer 在 ${repo}`], 'Why split it in two?'))
    expect(withoutDelegationWritingNote(told)).toBe('Why split it in two?')
    expect(chats.get(parentId).chat?.turn).toBe('running')
    // Members still take turns, and a result waits for the caller's turn as it always did.
    expect(store.call(second.id).state).toBe('queued')
    complete(chats.get(first.conversationId).sessionId!, 'Part one built')
    await waitFor(() => store.call(first.id).state === 'completed')
    expect(store.call(first.id).delivered).toBe(false)
    expect(store.call(second.id)).toMatchObject({ state: 'queued', waiting: 'parent' })
    complete(session, 'Because the halves ship apart')
    await waitFor(() => store.call(second.id).state === 'running')
    // The first result still waits: the second member edits the caller's directories now.
    expect(store.call(first.id).delivered).toBe(false)
    complete(chats.get(second.conversationId).sessionId!, 'Part two built')
    await waitFor(() => [first, second].every((call) => store.call(call.id).delivered))
    const back = chats.messages(parentId).filter((message) => message.eventKey.includes('agent-result:'))
    expect(back).toHaveLength(1)
    expect(back[0]?.text).toContain('Part one built')
    expect(back[0]?.text).not.toContain('委派的成员正在修改文件')
  })
  it('returns results that come back together in one message, for one turn of the caller', async () => {
    const tester = profiles.save({ name: 'Tester', agent: 'claude', capability: 'readOnly' })
    const first = await profiles.dispatch(parentId, reviewer.id, 'Review it')
    const second = await profiles.dispatch(parentId, tester.id, 'Test it')
    await waitFor(() => [first, second].every((call) => store.call(call.id).state === 'running'))
    complete(chats.get(first.conversationId).sessionId!, 'Looks right')
    complete(chats.get(second.conversationId).sessionId!, 'Tests pass')
    await waitFor(() => [first, second].every((call) => store.call(call.id).delivered))
    const returned = chats.chatPage(parentId).items.filter((item) => item.kind === 'user' && item.id.startsWith('u:agent-result:'))
    expect(returned.map((item) => item.id)).toEqual([`u:agent-result:${first.id},${second.id}`])
    expect(chats.messages(parentId).filter((message) => message.text.includes('Looks right') && message.text.includes('Tests pass'))).toHaveLength(1)
  })
  it('does not send again a result the caller read through its status tool', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const review = await profiles.dispatch(parentId, reviewer.id, 'Review it')
    const work = await profiles.dispatch(parentId, developer.id, 'Build it')
    await waitFor(() => [review, work].every((call) => store.call(call.id).state === 'running'))
    // Held while the developer edits; read in the meantime.
    complete(chats.get(review.conversationId).sessionId!, 'Looks right')
    await waitFor(() => store.call(review.id).state === 'completed')
    expect((await profiles.read(parentId)).find((call) => call.id === review.id)).toMatchObject({ result: 'Looks right', delivered: true })
    complete(chats.get(work.conversationId).sessionId!, 'Built')
    await waitFor(() => store.call(work.id).delivered)
    expect(chats.chatPage(parentId).items.filter((item) => item.kind === 'user' && item.id.startsWith('u:agent-result:')).map((item) => item.id)).toEqual([`u:agent-result:${work.id}`])
    expect(chats.messages(parentId).some((message) => message.text.includes('Looks right'))).toBe(false)
  })
  it('sends failures back to the parent instead of treating them as success', async () => {
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review')
    await waitFor(() => store.call(call.id).state === 'running')
    complete(chats.get(call.conversationId).sessionId!, 'Could not read the file', true)
    await waitFor(() => store.call(call.id).delivered)
    expect(store.call(call.id).state).toBe('failed')
    expect(chats.messages(parentId).some((message) => message.text.includes('"state":"failed"'))).toBe(true)
  })
  it('finds a saved agent by id, archived or not, and none under an id nothing was saved with', () => {
    profiles.archive(reviewer.id, true)
    expect(profiles.saved(reviewer.id)).toMatchObject({ id: reviewer.id, archivedAt: expect.any(Number) })
    expect(profiles.saved('7a2d3b5f-2c3d-4e4f-9a0b-1c2d3e4f5a6b')).toBeNull()
  })
  it('restores queued work and archived roles do not change its saved snapshot', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    await chats.send(parentId, 'Working')
    const call = await profiles.dispatch(parentId, developer.id, 'Build later')
    profiles.archive(developer.id, true)
    expect(profiles.available(parentId).map((profile) => profile.id)).toEqual([reviewer.id])
    await delivery.close(); await profiles.close()
    store = new AgentProfileStore(path.join(root, 'antumi.db'))
    profiles = new AgentProfileService(store, chats, { profile: () => {}, call: () => delivery?.tick() })
    bindDelivery()
    complete(chats.get(parentId).sessionId!, 'ready')
    await profiles.reconcile()
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(call.conversationId).profile?.archivedAt).toBeNull()
  })

  it('returns work to a task conversation and preserves its planning constraint', async () => {
    const parent = await chats.startForTask({ id: 'task-1', title: 'Plan a feature', agent: 'claude' }, {
      cwd: chats.get(parentId).workspacePath, extraDirs: [], planOnly: true, session: 'new', permissionMode: 'plan'
    })
    const call = await profiles.dispatch(parent.id, reviewer.id, 'Analyze the API')
    await waitFor(() => store.call(call.id).state === 'running')
    complete(chats.get(call.conversationId).sessionId!, 'API analysis complete')
    await waitFor(() => store.call(call.id).delivered)
    expect(chats.get(parent.id)).toMatchObject({ taskId: 'task-1', planOnly: true })
    expect(chats.messages(parent.id).some((message) => message.text.includes('API analysis complete'))).toBe(true)
  })

  it('runs developers whose scopes keep apart at once, and queues one that would meet another', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const repo = chats.get(parentId).projectPaths[0]!
    for (const dir of ['sim', 'host', 'docs']) mkdirSync(path.join(repo, dir))
    const simulation = await profiles.dispatch(parentId, developer.id, 'Run the simulation', undefined, 'shared', ['sim'])
    const host = await profiles.dispatch(parentId, developer.id, 'Change the host tool', undefined, 'shared', [path.join(repo, 'host')])
    const bench = await profiles.dispatch(parentId, developer.id, 'Extend the test bench', undefined, 'shared', ['sim/tb'])
    const whole = await profiles.dispatch(parentId, developer.id, 'Tidy the project')
    expect(simulation.scope).toEqual([path.join(repo, 'sim')])
    await waitFor(() => store.call(simulation.id).state === 'running' && store.call(host.id).state === 'running')
    await waitFor(() => store.call(bench.id).waiting === 'writer' && store.call(whole.id).waiting === 'writer')
    expect([store.call(bench.id).state, store.call(whole.id).state]).toEqual(['queued', 'queued'])
    // Each member is told where it may edit.
    expect(sent(chats.get(simulation.conversationId).sessionId!).at(-1)).toContain('你只能修改这些目录里的文件：sim。')
    // Another conversation is told of the members only where it meets them, and nothing of its own goes.
    const elsewhere = await chats.create('claude', [path.join(repo, 'docs')], false, { permissionMode: 'ask' })
    await chats.send(elsewhere.id, 'Write the guide', [], false, false, undefined, undefined, true)
    expect(sent(chats.get(elsewhere.id).sessionId!).at(-1)).toBe('Write the guide')
    const above = await chats.create('claude', [repo], false, { permissionMode: 'ask', deferStart: true })
    await expect(chats.send(above.id, 'Edit by itself')).rejects.toMatchObject({ reason: 'agent-call-writing', message: expect.stringContaining(`Developer 在 ${path.join(repo, 'sim')}`) })
    await chats.continue(above.id, undefined, undefined, false, true)
    await chats.send(above.id, 'Where is the old project?', [], false, false, undefined, undefined, true)
    expect(sent(chats.get(above.id).sessionId!).at(-1)).toBe(delegationWritingMessage([`Developer 在 ${path.join(repo, 'sim')}`, `Developer 在 ${path.join(repo, 'host')}`], 'Where is the old project?'))
    complete(chats.get(above.id).sessionId!, 'In the parent folder')
    complete(chats.get(elsewhere.id).sessionId!, 'Written')
    complete(chats.get(simulation.conversationId).sessionId!, 'Simulation passed')
    await waitFor(() => store.call(bench.id).state === 'running')
    expect(store.call(whole.id).state).toBe('queued')
    await profiles.cancelForParent(parentId)
  })
  it('hands a result back while only members in the caller\'s scopes still edit, telling it where they are', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const repo = chats.get(parentId).projectPaths[0]!
    const simulation = await profiles.dispatch(parentId, developer.id, 'Run the simulation', undefined, 'shared', ['sim'])
    const host = await profiles.dispatch(parentId, developer.id, 'Change the host tool', undefined, 'shared', ['host'])
    await waitFor(() => store.call(simulation.id).state === 'running' && store.call(host.id).state === 'running')
    complete(chats.get(host.conversationId).sessionId!, 'Host tool changed')
    await waitFor(() => store.call(host.id).delivered)
    expect(store.call(simulation.id).state).toBe('running')
    const told = sent(chats.get(parentId).sessionId!).at(-1) ?? ''
    expect(told.startsWith(delegationWritingMessage([`Developer 在 ${path.join(repo, 'sim')}`], ''))).toBe(true)
    expect(told).toContain('Host tool changed')
    // A member it did not scope still holds every result back.
    complete(chats.get(parentId).sessionId!, 'Merged the host change')
    const reader = await profiles.dispatch(parentId, reviewer.id, 'Review the host change')
    const whole = await profiles.dispatch(parentId, developer.id, 'Tidy the project')
    complete(chats.get(simulation.conversationId).sessionId!, 'Simulation passed')
    await waitFor(() => store.call(simulation.id).delivered && store.call(whole.id).state === 'running' && store.call(reader.id).state === 'running')
    complete(chats.get(parentId).sessionId!, 'Noted')
    complete(chats.get(reader.conversationId).sessionId!, 'Looks right')
    await waitFor(() => store.call(reader.id).state === 'completed')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(store.call(reader.id).delivered).toBe(false)
    await profiles.cancelForParent(parentId)
  })
  it('takes a scope only for a shared developer, inside what the caller may edit', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const repo = chats.get(parentId).projectPaths[0]!
    const invalid = expect.objectContaining({ reason: 'invalid-params' })
    await expect(profiles.dispatch(parentId, developer.id, 'Edit', undefined, 'shared', ['../elsewhere'])).rejects.toEqual(invalid)
    await expect(profiles.dispatch(parentId, reviewer.id, 'Read', undefined, 'shared', ['sim'])).rejects.toEqual(invalid)
    await expect(profiles.dispatch(parentId, developer.id, 'Edit', undefined, 'worktree', ['sim'])).rejects.toEqual(invalid)
    expect((await profiles.dispatch(parentId, developer.id, 'Edit all', 'all', 'shared', ['.'])).scope).toBeNull()
    const made = await profiles.dispatch(parentId, developer.id, 'Start a module', 'module', 'shared', ['new-module'])
    expect(made.scope).toEqual([path.join(repo, 'new-module')])
    expect((await profiles.dispatch(parentId, developer.id, 'Start a module', 'module', 'shared', ['new-module'])).id).toBe(made.id)
    await expect(profiles.dispatch(parentId, developer.id, 'Start a module', 'module', 'shared', ['other-module'])).rejects.toEqual(invalid)
    await profiles.cancelForParent(parentId)
  })
  it('serializes writers across conversations sharing a directory while readers run together', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const other = await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'ask' })
    const first = await profiles.dispatch(parentId, developer.id, 'Edit the module')
    await waitFor(() => store.call(first.id).state === 'running')
    const second = await profiles.dispatch(other.id, developer.id, 'Edit the same module')
    const reader = await profiles.dispatch(other.id, reviewer.id, 'Inspect the module')
    await waitFor(() => store.call(reader.id).state === 'running')
    expect(store.call(second.id).state).toBe('queued')
    await expect(chats.send(other.id, 'Edit while another writer runs')).rejects.toMatchObject({ reason: 'agent-call-writing' })
    // The user's own message goes, as between any two conversations in one project, with the note.
    await chats.continue(other.id, undefined, undefined, false, true)
    await chats.send(other.id, 'What does the module export?', [], false, false, undefined, undefined, true)
    expect(sent(chats.get(other.id).sessionId!).at(-1)).toBe(delegationWritingMessage([`Developer 在 ${chats.get(parentId).projectPaths[0]}`], 'What does the module export?'))
    complete(chats.get(other.id).sessionId!, 'A parser')
    await profiles.cancelForParent(parentId)
    profiles.tick()
    await waitFor(() => store.call(second.id).state === 'running')
    expect(chats.list(false, false, true).some((conversation) => conversation.id === second.conversationId)).toBe(true)
  })

  it('starts a developing member once the caller\'s turn ends, leaving the dev server it runs alone', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    await chats.send(parentId, 'Start the dev server, then get the module built')
    const session = chats.get(parentId).sessionId!
    background(session, 'bg-parent', 'pnpm dev')
    const call = await profiles.dispatch(parentId, developer.id, 'Build the module')
    await waitFor(() => store.call(call.id).waiting === 'parent')
    expect(store.call(call.id).state).toBe('queued')
    complete(session, 'delegated')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(store.call(call.id).waiting).toBeNull()
    expect(chats.get(parentId)).toMatchObject({ sessionId: session, chat: { turn: 'running' } })
    complete(chats.get(call.conversationId).sessionId!, 'Built')
    await waitFor(() => store.call(call.id).delivered)
    expect(chats.get(parentId).sessionId).toBe(session)
    expect(chats.messages(parentId).some((message) => message.text.includes('Built'))).toBe(true)
  })

  it('starts a reading member while the caller works on, holding its result until the turn ends', async () => {
    await chats.send(parentId, 'Get a review, then keep going')
    const session = chats.get(parentId).sessionId!
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(store.call(call.id).waiting).toBeNull()
    expect(chats.get(parentId).chat?.turn).toBe('running')
    complete(chats.get(call.conversationId).sessionId!, 'No defects found')
    await waitFor(() => store.call(call.id).state === 'completed')
    await profiles.reconcile()
    expect(store.call(call.id).delivered).toBe(false)
    complete(session, 'Kept going')
    await waitFor(() => store.call(call.id).delivered)
    expect(chats.messages(parentId).some((message) => message.text.includes('No defects found'))).toBe(true)
  })

  it('frees an idle caller\'s slot while its members work', async () => {
    await chats.send(parentId, 'Get a review')
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(parentId).sessionId).not.toBeNull()
    complete(chats.get(parentId).sessionId!, 'delegated')
    await waitFor(() => chats.get(parentId).sessionId === null)
    expect(store.call(call.id).state).toBe('running')
  })

  // #44: the user's continue and send are two calls; the launch's end must not let it go in between.
  it.each(['readOnly', 'scoped'] as const)('keeps a caller the user wakes while a %s member works until that turn is over', async (kind) => {
    await chats.send(parentId, 'Get the work done')
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    mkdirSync(path.join(chats.get(parentId).projectPaths[0]!, 'src'))
    const call = kind === 'readOnly'
      ? await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      : await profiles.dispatch(parentId, developer.id, 'Edit the module', undefined, 'shared', ['src'])
    complete(chats.get(parentId).sessionId!, 'delegated')
    await waitFor(() => store.call(call.id).state === 'running' && chats.get(parentId).sessionId === null)
    const woken = await chats.continue(parentId, undefined, undefined, false, true)
    expect(woken.sessionId).not.toBeNull()
    delivery.tick(); await new Promise((resolve) => setTimeout(resolve, 30))
    expect(chats.get(parentId).sessionId).toBe(woken.sessionId)
    await chats.send(parentId, 'Anything back yet?', [], false, false, undefined, undefined, true)
    expect(chats.get(parentId).chat?.turn).toBe('running')
    expect(sent(woken.sessionId!).at(-1)).toContain('Anything back yet?')
    complete(woken.sessionId!, 'Still waiting on the member')
    await waitFor(() => chats.get(parentId).sessionId === null)
    expect(chats.messages(parentId).some((message) => message.role === 'assistant' && message.text === 'Still waiting on the member')).toBe(true)
    expect(store.call(call.id).state).toBe('running')
    await profiles.cancelForParent(parentId)
  })

  it('returns the caller slot through the delivery coordinator before starting a queued member', async () => {
    await chats.send(parentId, 'Get a review')
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 1 } }, () => { profiles.tick(); delivery?.tick() })
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    // The caller's own slot is the one it waits on, so it waits on the caller's turn, not on a slot.
    await waitFor(() => store.call(call.id).waiting === 'parent')
    complete(chats.get(parentId).sessionId!, 'delegated')
    await waitFor(() => chats.get(parentId).chat?.turn === 'idle')
    await profiles.reconcile()
    await waitFor(() => chats.get(parentId).sessionId === null)
    await waitFor(() => store.call(call.id).state === 'running')
    expect(store.call(call.id).waiting).toBeNull()
  })

  it('finishes a member that leaves a command running, stopping it and saying so', async () => {
    const call = await profiles.dispatch(parentId, reviewer.id, 'Check the preview')
    await waitFor(() => store.call(call.id).state === 'running')
    const child = chats.get(call.conversationId)
    background(child.sessionId!, 'bg-child', 'pnpm preview')
    complete(child.sessionId!, 'The preview is up on port 4173')
    await waitFor(() => store.call(call.id).delivered)
    expect(store.call(call.id).state).toBe('completed')
    expect(store.call(call.id).result).toMatch(/^The preview is up on port 4173\n\n.*pnpm preview/)
    expect(chats.get(child.id).sessionId).toBeNull()
  })

  it('lets an edit start beside a dev server another conversation runs, and tells the member of it', async () => {
    const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
    const other = await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'ask' })
    await chats.send(other.id, 'Run the dev server')
    const session = chats.get(other.id).sessionId!
    background(session, 'bg-other', 'pnpm dev --port 5173')
    const call = await profiles.dispatch(parentId, developer.id, 'Edit the module')
    await waitFor(() => store.call(call.id).waiting === 'writer')
    complete(session, 'The server runs')
    await waitFor(() => store.call(call.id).state === 'running')
    expect(chats.get(other.id).sessionId).toBe(session)
    expect(chats.messages(call.conversationId).some((message) => message.role === 'user' && message.text.includes('- pnpm dev --port 5173'))).toBe(true)
  })

  it('says a member waits for a free slot', async () => {
    const other = await chats.create('claude', chats.get(parentId).projectPaths, false, { permissionMode: 'ask' })
    await chats.send(other.id, 'Busy elsewhere')
    // Gone: an idle caller would be stopped to make room.
    await chats.stop(parentId)
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 1 } }, () => { profiles.tick(); delivery?.tick() })
    const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
    await waitFor(() => store.call(call.id).waiting === 'capacity')
    expect(store.call(call.id).state).toBe('queued')
  })

  it('shows a member back at work as soon as its request is answered', async () => {
    const call = await profiles.dispatch(parentId, reviewer.id, 'Inspect the module')
    await waitFor(() => store.call(call.id).state === 'running')
    const child = chats.get(call.conversationId)
    daemon.emit(child.sessionId!, { type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_ask-1' } })
    await waitFor(() => store.call(call.id).state === 'awaiting')
    await chats.respond(child.id, 'ask-1', { decision: 'allow' })
    await waitFor(() => store.call(call.id).state === 'running')
    complete(child.sessionId!, 'Inspected')
    await waitFor(() => store.call(call.id).state === 'completed')
  })

  it('keeps an idle caller running while its only open member waits on the user', async () => {
    await chats.send(parentId, 'Get the module inspected')
    const session = chats.get(parentId).sessionId!
    const call = await profiles.dispatch(parentId, reviewer.id, 'Inspect the module')
    await waitFor(() => store.call(call.id).state === 'running')
    const child = chats.get(call.conversationId)
    daemon.emit(child.sessionId!, { type: 'control_request', request_id: 'ask-2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_ask-2' } })
    await waitFor(() => store.call(call.id).state === 'awaiting')
    complete(session, 'delegated')
    await waitFor(() => chats.get(parentId).chat?.turn === 'idle')
    await profiles.reconcile()
    expect(chats.get(parentId).sessionId).toBe(session)
    // Back at work, the member is what the caller's slot goes to.
    await chats.respond(child.id, 'ask-2', { decision: 'allow' })
    await waitFor(() => store.call(call.id).state === 'running')
    await waitFor(() => chats.get(parentId).sessionId === null)
  })

  it('marks a vanished process as failed after reconciliation', async () => {
    const call = await profiles.dispatch(parentId, reviewer.id, 'Inspect the module')
    await waitFor(() => store.call(call.id).state === 'running')
    await chats.stop(call.conversationId)
    await profiles.reconcile()
    await waitFor(() => store.call(call.id).delivered)
    expect(store.call(call.id)).toMatchObject({ state: 'failed', delivered: true })
  })
  describe('a member in a worktree of its own', () => {
    let repo: string
    let developer: AgentProfile
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim()
    // What the member's conversation was sent first.
    const firstMessage = (conversationId: string) => chats.messages(conversationId).find((message) => message.role === 'user')?.text ?? ''
    beforeEach(async () => {
      repo = path.join(root, 'repo'); mkdirSync(repo)
      git(repo, 'init', '-q', '-b', 'main')
      writeFileSync(path.join(repo, 'a.txt'), 'a')
      git(repo, 'add', 'a.txt'); git(repo, 'commit', '-q', '-m', 'a')
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup: null })
      developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
      parentId = (await chats.create('claude', [repo], false, { permissionMode: 'ask' })).id
    })

    it('works beside other members and the caller, on a branch from the caller\'s commit, and reports what git holds', async () => {
      const head = git(repo, 'rev-parse', 'HEAD')
      const first = await profiles.dispatch(parentId, developer.id, 'Rename the module', 'wt-1', 'worktree')
      const second = await profiles.dispatch(parentId, developer.id, 'Rename the other module', 'wt-2', 'worktree')
      expect(first).toMatchObject({ workspace: 'worktree', worktree: null, readOnly: false })
      await waitFor(() => store.call(first.id).state === 'running' && store.call(second.id).state === 'running')
      const laid = store.call(first.id).worktree!
      expect(laid).toMatchObject({ source: repo, base: head, stage: 'ready', setupFailures: [], outcome: null, removed: false })
      expect(laid.dir.startsWith(path.join(root, 'worktrees'))).toBe(true)
      expect(git(laid.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(laid.branch)
      expect(chats.get(first.conversationId).projectPaths).toEqual([laid.dir])
      expect(store.call(second.id).worktree!.dir).not.toBe(laid.dir)
      expect(firstMessage(first.conversationId)).toContain(`分支 \`${laid.branch}\``)
      // Neither member edits the caller's checkout: the caller goes on, and nothing reads as writing.
      expect(profiles.summary(parentId)).toMatchObject({ open: 2, writing: false })
      await chats.continue(parentId)
      await chats.send(parentId, 'Meanwhile, update the docs')
      expect(projects.recent()).not.toContain(laid.dir)
      // The member commits on its branch; its result carries what git says of it.
      writeFileSync(path.join(laid.dir, 'b.txt'), 'b')
      git(laid.dir, 'add', 'b.txt'); git(laid.dir, 'commit', '-q', '-m', 'b')
      writeFileSync(path.join(laid.dir, 'c.txt'), 'c')
      complete(chats.get(parentId).sessionId!, 'docs updated')
      complete(chats.get(first.conversationId).sessionId!, 'Renamed and committed')
      await waitFor(() => store.call(first.id).delivered)
      const done = store.call(first.id)
      expect(done.worktree!.outcome).toEqual({ branch: laid.branch, head: git(laid.dir, 'rev-parse', 'HEAD'), commits: 1, changes: 1, error: null })
      expect(done.result).toContain('Renamed and committed')
      expect(done.result).toContain(`（worktree 委派：分支 \`${laid.branch}\`，1 个提交，1 个未提交文件。有 1 个未提交文件留在 worktree 里`)
      const delivery = chats.messages(parentId).find((message) => message.eventKey.includes('agent-result:'))!
      expect(JSON.parse(delivery.text.split('\n')[1]!)).toMatchObject({ callId: first.id, worktree: { dir: laid.dir, branch: laid.branch, base: head, outcome: { commits: 1 } } })
      expect(store.call(second.id).state).toBe('running')
      await expect(profiles.resume(parentId, first.id)).rejects.toMatchObject({ reason: 'agent-call-resume-worktree' })
    })

    it('starts while the caller\'s turn goes on, as it edits nothing of the caller\'s', async () => {
      await chats.send(parentId, 'Rename things, and get the other module renamed meanwhile')
      const session = chats.get(parentId).sessionId!
      const call = await profiles.dispatch(parentId, developer.id, 'Rename the other module', 'wt-mid', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      expect(chats.get(parentId)).toMatchObject({ sessionId: session, chat: { turn: 'running' } })
      expect(store.call(call.id).worktree?.stage).toBe('ready')
      complete(chats.get(call.conversationId).sessionId!, 'Renamed')
      await waitFor(() => store.call(call.id).state === 'completed')
      // Its result waits for the caller's turn all the same.
      expect(store.call(call.id).delivered).toBe(false)
      complete(session, 'done for now')
      await waitFor(() => store.call(call.id).delivered)
    })

    it('refuses one the caller cannot carry: a reader, an uncommitted checkout, a plain folder', async () => {
      await expect(profiles.dispatch(parentId, reviewer.id, 'Review', 'r', 'worktree')).rejects.toMatchObject({ reason: 'invalid-params' })
      writeFileSync(path.join(repo, 'draft.txt'), 'draft')
      await expect(profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')).rejects.toMatchObject({ reason: 'delegation-dirty' })
      rmSync(path.join(repo, 'draft.txt'))
      const plain = (await chats.create('claude', [path.join(root, 'project')], false, { permissionMode: 'ask' })).id
      await expect(profiles.dispatch(plain, developer.id, 'Edit', 'e', 'worktree')).rejects.toMatchObject({ reason: 'invalid-params' })
      // The same reference with the other workspace is other work.
      await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await expect(profiles.dispatch(parentId, developer.id, 'Edit', 'e')).rejects.toMatchObject({ reason: 'invalid-params' })
    })

    it('runs the project\'s setup in the worktree before the member starts, and tells it what failed', async () => {
      const ran: string[] = []
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup: {
        requireTrusted: async (paths) => paths.map((repoPath) => ({ repoPath, topLevel: repoPath, config: { setup: 'pnpm install' }, hash: 'h' })),
        setUp: async (conversationId, worktrees) => { ran.push(...worktrees.map((each) => each.dir)); expect(chats.get(conversationId).projectPaths).toEqual([worktrees[0]!.dir]); return ['在 worktree 运行 `pnpm install` 失败'] }
      } })
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      expect(ran).toEqual([store.call(call.id).worktree!.dir])
      expect(store.call(call.id).worktree).toMatchObject({ stage: 'ready', setupFailures: ['在 worktree 运行 `pnpm install` 失败'] })
      expect(firstMessage(call.conversationId)).toContain('项目的 setup 没有全部成功')
    })

    it('reads the worktree when a call is cancelled, and lets the folder go only afterwards', async () => {
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      expect(profiles.callOpen(call.id)).toBe(true)
      expect(profiles.worktreeCalls()).toEqual([{ dir: store.call(call.id).worktree!.dir, id: call.id, parentId, conversationId: call.conversationId, open: true }])
      await expect(profiles.confirmCallClosed(call.id)).rejects.toMatchObject({ reason: 'delegation-open' })
      await profiles.cancel(parentId, call.id)
      expect(store.call(call.id)).toMatchObject({ state: 'cancelled', worktree: { outcome: { commits: 0, changes: 0 } } })
      await profiles.confirmCallClosed(call.id)
      expect(store.call(call.id).worktree!.removed).toBe(false)
      await profiles.worktreeRemoved(call.id)
      expect(store.call(call.id).worktree!.removed).toBe(true)
      expect(profiles.worktreeCalls()).toEqual([])
    })

    it('forgets a deleted caller\'s calls, but one whose worktree is still there only once it goes', async () => {
      const plain = await profiles.dispatch(parentId, reviewer.id, 'Review', 'r')
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      await chats.delete(parentId)
      expect(conversations.get(call.conversationId)).toBeNull()
      await profiles.forgetCalls(parentId)
      expect(store.calls(parentId).map((each) => each.id)).toEqual([call.id])
      expect(profiles.worktreeCalls()).toMatchObject([{ id: call.id, open: false }])
      await profiles.worktreeRemoved(call.id)
      expect(store.calls(parentId)).toEqual([])
      expect(() => store.call(plain.id)).toThrow()
    })

    // A setup that waits to be let go, telling whether it was called off meanwhile.
    const heldSetup = () => {
      let release = () => {}
      const held = new Promise<void>((resolve) => { release = resolve })
      const seen: { aborted: boolean }[] = []
      const setup = {
        requireTrusted: async (paths: readonly string[]) => paths.map((repoPath) => ({ repoPath, topLevel: repoPath, config: { setup: 'pnpm install' }, hash: 'h' })),
        setUp: async (_id: string, _worktrees: readonly { dir: string }[], _setups: readonly unknown[], signal?: AbortSignal) => {
          await held
          seen.push({ aborted: signal?.aborted ?? false })
          return signal?.aborted ? [] : ['setup failed']
        }
      }
      return { setup, release: () => release(), seen }
    }

    it('calls a setup off when the call is cancelled while it runs, and settles the stage so nothing shows it setting up', async () => {
      const { setup, release, seen } = heldSetup()
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup })
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).worktree?.stage === 'setup')
      await profiles.cancel(parentId, call.id)
      expect(store.call(call.id)).toMatchObject({ state: 'cancelled', worktree: { stage: 'setup' } })
      release()
      await waitFor(() => store.call(call.id).worktree?.stage === 'ready')
      expect(seen).toEqual([{ aborted: true }])
      expect(store.call(call.id)).toMatchObject({ state: 'cancelled', worktree: { setupFailures: [] } })
    })

    it('runs a setup cut short by a restart again before the member starts', async () => {
      const { setup } = heldSetup()
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup })
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).worktree?.stage === 'setup')
      // A new process finds the record mid-setup, with no setup of its own running. The one that
      // started it goes first: two services over one record would race to start the member.
      const ran: string[] = []
      await delivery.close(); await profiles.close()
      store = new AgentProfileStore(path.join(root, 'antumi.db'))
      profiles = new AgentProfileService(store, chats, { profile: () => {}, call: () => delivery?.tick() }, undefined, undefined, { ready: () => ready, disabled: () => disabled, usage: () => usage })
      bindDelivery()
      profiles.setWorkspaces({ root: path.join(root, 'worktrees'), setup: { ...setup, setUp: async (_id: string, worktrees: readonly { dir: string }[]) => { ran.push(...worktrees.map((each) => each.dir)); return ['second run failed'] } } })
      await profiles.reconcile()
      await waitFor(() => store.call(call.id).worktree?.stage === 'ready')
      expect(ran).toEqual([store.call(call.id).worktree!.dir])
      await waitFor(() => store.call(call.id).state === 'running')
      expect(firstMessage(call.conversationId)).toContain('second run failed')
    })

    it('goes on in the same worktree when the user interrupts it to set it right', async () => {
      const call = await profiles.dispatch(parentId, developer.id, 'Rename the module', 'wt-redirect', 'worktree')
      await waitFor(() => store.call(call.id).state === 'running')
      const laid = store.call(call.id).worktree!
      const before = chats.get(call.conversationId).sessionId!
      writeFileSync(path.join(laid.dir, 'half.txt'), 'half done')
      await profiles.redirect(parentId, call.id, 'Keep the old name exported as an alias')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      expect(child.sessionId).not.toBe(before)
      expect(child.projectPaths).toEqual([laid.dir])
      // Nothing was laid out again, and nothing read as an end.
      expect(store.call(call.id).worktree).toEqual(laid)
      expect(readFileSync(path.join(laid.dir, 'half.txt'), 'utf8')).toBe('half done')
      const told = sent(child.sessionId!).at(-1) ?? ''
      expect(told).toContain('用户补充：Keep the old name exported as an alias')
      expect(told).toContain(`分支 \`${laid.branch}\``)
      git(laid.dir, 'add', 'half.txt'); git(laid.dir, 'commit', '-q', '-m', 'half')
      complete(child.sessionId!, 'Renamed, alias kept')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', attempt: 1, redirects: 1, worktree: { outcome: { branch: laid.branch, commits: 1, changes: 0 } } })
      // Once ended it is as any worktree call: not taken up again.
      await expect(profiles.redirect(parentId, call.id, 'One more')).rejects.toMatchObject({ reason: 'agent-call-redirect-not-running' })
    })

    it('stays queued while the repository is busy, and fails if the caller turned dirty meanwhile', async () => {
      let busy = true
      profiles.setGitLock(async (_dirs, run) => { if (busy) throw new (await import('./rejection')).Rejection('git-busy'); return run() })
      const call = await profiles.dispatch(parentId, developer.id, 'Edit', 'e', 'worktree')
      await waitFor(() => store.call(call.id).waiting === 'writer')
      expect(store.call(call.id)).toMatchObject({ state: 'queued', worktree: null })
      writeFileSync(path.join(repo, 'draft.txt'), 'draft')
      busy = false
      profiles.tick()
      await waitFor(() => store.call(call.id).state === 'failed')
      expect(store.call(call.id).error).toContain('未提交')
    })
  })
  describe('going on with a call that stopped short', () => {
    const later = () => new Promise((resolve) => setTimeout(resolve, 5))

    it('goes on in its own conversation, telling it what changed since and the caller what came back', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the reminder change')
      await waitFor(() => store.call(call.id).state === 'running')
      complete(chats.get(call.conversationId).sessionId!, 'the run broke', true)
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'failed', attempt: 0 })
      expect(store.call(call.id).endedAt).not.toBeNull()
      // The caller goes on with the user for a turn before anyone comes back to the call.
      complete(chats.get(parentId).sessionId!, 'noted the failure')
      await later()
      await chats.send(parentId, 'rename the setting to reminderLead')
      complete(chats.get(parentId).sessionId!, 'renamed')
      expect(profiles.resumeCheck(parentId, call.id)).toEqual({ blocker: null, turnsSince: 1, redoneBy: null })

      const resumed = await profiles.resume(parentId, call.id, '接口改名了，按新名字看')
      expect(resumed).toMatchObject({ state: 'queued', attempt: 1, delivered: false, resumedFrom: { state: 'failed', error: 'the run broke', turnsSince: 1, note: '接口改名了，按新名字看' } })
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      expect(child.id).toBe(call.conversationId)
      const told = sent(child.sessionId!).at(-1) ?? ''
      expect(told).toContain('中断后主会话又进行了 1 轮')
      expect(told).toContain('用户补充：接口改名了，按新名字看')
      expect(told).toContain('Review the reminder change')

      complete(child.sessionId!, 'Found the overlap at midnight')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Found the overlap at midnight' })
      await waitFor(() => chats.messages(parentId).some((message) => message.text.includes('Found the overlap at midnight')))
      const back = chats.messages(parentId).findLast((message) => message.text.includes('Found the overlap at midnight'))?.text ?? ''
      expect(back).toContain('"resumed"')
      expect(back).toContain('"turnsSince":1')
      expect(back).toContain('Review the reminder change')
    })

    it('goes on after a cancel, and not with one done, never started, taken up too often, or editing past a read-only caller', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Inspect the module')
      await waitFor(() => store.call(call.id).state === 'running')
      await profiles.cancel(parentId, call.id)
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBeNull()
      await profiles.resume(parentId, call.id)
      await waitFor(() => store.call(call.id).state === 'running')
      expect(sent(chats.get(call.conversationId).sessionId!).at(-1)).toContain('你之前的工作被取消了')
      complete(chats.get(call.conversationId).sessionId!, 'inspected')
      await waitFor(() => store.call(call.id).state === 'completed')
      await expect(profiles.resume(parentId, call.id)).rejects.toMatchObject({ reason: 'agent-call-resume-completed' })

      store.patchCall(call.id, { state: 'failed', attempt: 3 })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBe('limit')
      store.patchCall(call.id, { attempt: 0, error: '成员启动中断，请重新委派' })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBe('not-started')
      store.patchCall(call.id, { error: 'error', readOnly: false })
      conversations.setWorkspaceReadOnly(parentId, true)
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBe('read-only')
    })

    it('says when a later call already did the same work', async () => {
      const first = await profiles.dispatch(parentId, reviewer.id, 'Review it', 'first')
      await waitFor(() => store.call(first.id).state === 'running')
      complete(chats.get(first.conversationId).sessionId!, 'broke', true)
      await waitFor(() => store.call(first.id).delivered)
      complete(chats.get(parentId).sessionId!, 'will retry')
      await later()
      const again = await profiles.dispatch(parentId, reviewer.id, 'Review it', 'again')
      await waitFor(() => store.call(again.id).state === 'running')
      complete(chats.get(again.conversationId).sessionId!, 'reviewed')
      await waitFor(() => store.call(again.id).state === 'completed')
      expect(profiles.resumeCheck(parentId, first.id).redoneBy).toBe(again.id)
    })
  })
  describe('the user interrupting a member to set it right', () => {
    it('stops it and has it go on in its own conversation with what they said, handing nothing back in between', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      const before = chats.get(call.conversationId).sessionId!
      const redirected = await profiles.redirect(parentId, call.id, '  别看 generated 目录  ')
      expect(redirected).toMatchObject({ state: 'queued', attempt: 1, redirects: 1, delivered: false, result: null, error: null, endedAt: null,
        resumedFrom: { state: 'cancelled', redirected: true, note: '别看 generated 目录', turnsSince: 0 } })
      expect(chats.get(call.conversationId).sessionId).toBeNull()
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      expect(child.sessionId).not.toBe(before)
      const told = sent(child.sessionId!).at(-1) ?? ''
      expect(told).toContain('用户打断了你正在做的这一步')
      expect(told).toContain('用户补充：别看 generated 目录')
      expect(told).toContain('Review the module')
      expect(told).not.toContain('被取消')
      // The caller heard nothing of it: no result came back, cancelled or otherwise.
      expect(chats.messages(parentId).filter((message) => message.eventKey.includes('agent-result:'))).toEqual([])
      expect(chats.get(parentId).sessionId).toBeNull()

      complete(child.sessionId!, 'Reviewed, generated left out')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Reviewed, generated left out' })
      await waitFor(() => chats.messages(parentId).some((message) => message.text.includes('Reviewed, generated left out')))
      const back = chats.messages(parentId).filter((message) => message.eventKey.includes('agent-result:'))
      expect(back).toHaveLength(1)
      expect(back[0]?.text).toContain('用户打断并补充了说明')
      expect(back[0]?.text).not.toContain('"state":"cancelled"')
    })

    it('does not count against the times a call may be taken up again', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      await profiles.redirect(parentId, call.id, 'Look at the tests first')
      await waitFor(() => store.call(call.id).state === 'running')
      await profiles.redirect(parentId, call.id, 'And the fixtures')
      await waitFor(() => store.call(call.id).state === 'running')
      complete(chats.get(call.conversationId).sessionId!, 'the run broke', true)
      await waitFor(() => store.call(call.id).state === 'failed')
      expect(store.call(call.id)).toMatchObject({ attempt: 2, redirects: 2 })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBeNull()
      // Three goes after a failure are still the limit, however often the user redirected it.
      store.patchCall(call.id, { attempt: 4 })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBeNull()
      store.patchCall(call.id, { attempt: 5 })
      expect(profiles.resumeCheck(parentId, call.id).blocker).toBe('limit')
    })

    it('refuses one that is not at work, another caller\'s, or one that would edit for a caller that may now only read', async () => {
      const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
      await chats.send(parentId, 'Working')
      const queued = await profiles.dispatch(parentId, developer.id, 'Build later')
      await expect(profiles.redirect(parentId, queued.id, 'Start with the tests')).rejects.toMatchObject({ reason: 'agent-call-redirect-not-running' })
      expect(store.call(queued.id)).toMatchObject({ state: 'queued', attempt: 0 })
      complete(chats.get(parentId).sessionId!, 'delegated')
      await waitFor(() => store.call(queued.id).state === 'running')
      const elsewhere = path.join(root, 'elsewhere'); mkdirSync(elsewhere)
      const other = await chats.create('claude', [elsewhere], false, { permissionMode: 'ask' })
      await expect(profiles.redirect(other.id, queued.id, 'Not yours')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
      conversations.setWorkspaceReadOnly(parentId, true)
      await expect(profiles.redirect(parentId, queued.id, 'Start with the tests')).rejects.toMatchObject({ reason: 'agent-call-redirect-read-only' })
      expect(store.call(queued.id)).toMatchObject({ state: 'running', attempt: 0 })
      expect(chats.get(queued.conversationId).sessionId).not.toBeNull()
    })
  })
  describe('the user speaking to a member at work', () => {
    const timing = { ...STEER_TIMING }
    beforeEach(() => { STEER_TIMING.settleMs = 150 })
    afterEach(() => { Object.assign(STEER_TIMING, timing) })
    const turns = (id: string) => chats.chatPage(id).items.filter((item) => item.kind === 'turn')

    it('puts a message into the turn the member runs, and the call ends on that same turn', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      // Anything but a message into the turn is still the caller's to manage.
      expect(() => profiles.guardUser(child.id, true)).toThrow(expect.objectContaining({ reason: 'agent-call-managed' }))
      expect(() => profiles.guardUser(child.id)).not.toThrow()
      await chats.steer(child.id, 'Leave the generated files out of it', [], 'steer-1')
      expect(chats.chatPage(child.id).items.find((item) => item.id === 'u:steer-1')).toMatchObject({ kind: 'user', steer: true })
      expect(store.call(call.id).state).toBe('running')
      complete(child.sessionId!, 'Reviewed, generated files left out')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Reviewed, generated files left out' })
      expect(turns(child.id)).toHaveLength(1)
      // The work is over: nothing more goes in.
      await expect(chats.steer(child.id, 'One more thing')).rejects.toMatchObject({ reason: 'agent-call-managed' })
    })

    it('waits for the turn an agent runs for a message that came too late, and ends the call on that one', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      await chats.steer(child.id, 'Check the migration too')
      complete(child.sessionId!, 'Reviewed the module')
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      // The turn is over, and for a moment nothing says whether another follows.
      await pause(40)
      expect(store.call(call.id).state).toBe('running')
      // Claude read it after its turn ended and starts a turn of its own for it.
      daemon.emit(child.sessionId!, { type: 'system', subtype: 'init', session_id: 'late' })
      await pause(STEER_TIMING.settleMs + 100)
      expect(store.call(call.id).state).toBe('running')
      expect(chats.get(child.id).sessionId).toBe(child.sessionId)
      complete(child.sessionId!, 'Reviewed the module and the migration')
      await waitFor(() => store.call(call.id).delivered)
      expect(store.call(call.id)).toMatchObject({ state: 'completed', result: 'Reviewed the module and the migration' })
    })

    it('takes the caller passing a word on to its own member at work, and to no other', async () => {
      const developer = profiles.save({ name: 'Developer', agent: 'claude', capability: 'develop' })
      await chats.send(parentId, 'Working')
      const queued = await profiles.dispatch(parentId, developer.id, 'Build later')
      // Not started yet: there is no turn to put it into.
      await expect(profiles.steer(parentId, queued.id, 'Start with the tests')).rejects.toMatchObject({ reason: 'chat-no-steer' })
      complete(chats.get(parentId).sessionId!, 'delegated')
      await waitFor(() => store.call(queued.id).state === 'running')
      const child = chats.get(queued.conversationId)
      const elsewhere = path.join(root, 'elsewhere'); mkdirSync(elsewhere)
      const other = await chats.create('claude', [elsewhere], false, { permissionMode: 'ask' })
      await expect(profiles.steer(other.id, queued.id, 'Not yours')).rejects.toMatchObject({ reason: 'agent-call-forbidden' })
      await profiles.steer(parentId, queued.id, 'Leave the generated files alone')
      expect(sent(child.sessionId!).at(-1)).toBe('Leave the generated files alone')
      expect(chats.chatPage(child.id).items.filter((item) => item.kind === 'user').at(-1)).toMatchObject({ text: 'Leave the generated files alone', steer: true })
      complete(child.sessionId!, 'Built, generated files untouched')
      await waitFor(() => store.call(queued.id).delivered)
      expect(store.call(queued.id)).toMatchObject({ state: 'completed', result: 'Built, generated files untouched', attempt: 0 })
      await expect(profiles.steer(parentId, queued.id, 'One more thing')).rejects.toMatchObject({ reason: 'agent-call-managed' })
    })

    it('refuses a message for a call that was cancelled, writing nothing to its agent', async () => {
      const call = await profiles.dispatch(parentId, reviewer.id, 'Review the module')
      await waitFor(() => store.call(call.id).state === 'running')
      const child = chats.get(call.conversationId)
      await profiles.cancel(parentId, call.id)
      await expect(chats.steer(child.id, 'Too late')).rejects.toMatchObject({ reason: 'agent-call-managed' })
      expect(daemon.written(child.sessionId!).filter((frame) => JSON.stringify(frame).includes('Too late'))).toEqual([])
    })
  })
})

describe('delegatedMode', () => {
  const all = ['ask', 'acceptEdits', 'plan', 'auto', 'readOnly', 'bypass']
  it('keeps the caller\'s mode where the member has it', () => {
    for (const mode of ['ask', 'acceptEdits', 'auto', 'bypass']) expect(delegatedMode(mode, true, all)).toBe(mode)
    expect(delegatedMode(null, false, all)).toBe('ask')
  })
  it('falls to the next mode down the member has, never past what the caller was allowed', () => {
    expect(delegatedMode('auto', false, ['ask', 'acceptEdits', 'bypass'])).toBe('acceptEdits')
    expect(delegatedMode('bypass', true, ['ask', 'readOnly'])).toBe('ask')
    expect(delegatedMode('bypass', false, all)).toBe('acceptEdits')
  })
  it('takes the profile\'s mode over the caller\'s, falling down as the caller\'s would', () => {
    expect(delegatedMode('ask', false, all, 'bypass')).toBe('bypass')
    expect(delegatedMode('bypass', true, all, 'acceptEdits')).toBe('acceptEdits')
    expect(delegatedMode('ask', false, ['ask', 'acceptEdits', 'bypass'], 'auto')).toBe('acceptEdits')
  })
})
