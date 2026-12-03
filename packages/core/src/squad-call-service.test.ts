import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { squadModes, type Squad } from '@antumi/protocol'
import { adapterOf } from './agents'
import { AgentMemoryService } from './agent-memory-service'
import { AgentMemoryStore } from './agent-memory-store'
import { AgentProfileService } from './agent-profile-service'
import { AgentProfileStore } from './agent-profile-store'
import { AttachmentStore } from './attachment-store'
import { ConversationService } from './conversation-service'
import { ConversationStore } from './conversation-store'
import { fakeChatDaemon } from './fake-chat-agent'
import { ProjectRegistry } from './project-registry'
import { SquadCallService } from './squad-call-service'
import { SquadCallStore } from './squad-call-store'
import { SquadService } from './squad-service'
import { SquadStore } from './squad-store'
import { TaskService } from './task-service'
import { TaskStore } from './task-store'

describe('a chat invoking a team', () => {
  let root: string
  let repo: string
  let db: string
  let tasks: TaskStore
  let conversationStore: ConversationStore
  let projects: ProjectRegistry
  let chats: ConversationService
  let taskService: TaskService
  let squads: SquadService
  let profiles: AgentProfileService
  let calls: SquadCallService
  let store: SquadCallStore
  let daemon: ReturnType<typeof fakeChatDaemon>
  let parentId: string
  let squad: Squad
  let exhausted: boolean
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const commit = (cwd: string) => { git(cwd, 'add', '.'); git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'test') }
  const waitFor = async (check: () => boolean) => expect.poll(check, { timeout: 5000 }).toBe(true)
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'antumi-team-call-')))
    repo = path.join(root, 'app'); mkdirSync(repo)
    git(repo, 'init', '-q'); writeFileSync(path.join(repo, 'initial.txt'), 'initial'); commit(repo)
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git(repo, 'switch', '-qc', 'current-feature')
    writeFileSync(path.join(repo, 'feature.txt'), 'current feature'); commit(repo)
    db = path.join(root, 'antumi.db')
    tasks = new TaskStore(db); projects = new ProjectRegistry(db); conversationStore = new ConversationStore(db)
    daemon = fakeChatDaemon(); daemon.reply = () => {}
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    chats = new ConversationService(conversationStore, daemon, path.join(root, 'sessions'), (event) => {
      if (event.type === 'changed') { taskService?.chatChanged(event.conversation); squads?.conversationChanged(event.conversation) }
      if (event.type === 'chatItems') squads?.observe(event.conversationId, event.items)
      calls?.tick()
    }, projects, attachments)
    taskService = new TaskService(tasks, projects, path.join(root, 'worktrees'), () => calls?.tick(), attachments, chats)
    squads = new SquadService(new SquadStore(db), taskService, chats, { squad: () => {}, run: () => calls?.tick() })
    profiles = new AgentProfileService(new AgentProfileStore(db), chats, { profile: () => {}, call: () => {} })
    store = new SquadCallStore(db); exhausted = false
    calls = new SquadCallService(store, taskService, squads, chats, profiles, {
      changed: () => {}, trust: async () => {}, disabled: () => [],
      quota: () => ({ state: exhausted ? 'exhausted' : 'ok', window: null, stale: false })
    })
    squads.setProfiles((id) => profiles.get(id))
    squads.registerRunPolicy({ snapshot: (id) => calls.snapshot(id), brief: (id) => calls.brief(id), beforeStart: (id) => calls.beforeStart(id), beforeFinish: (run) => calls.beforeFinish(run), memberAllowed: (member) => calls.memberAllowed(member), developBlocked: (run, launchedWithBypass) => calls.developBlocked(run, launchedWithBypass) })
    taskService.setSquads(squads); taskService.setWorkspaceStarts((id) => calls.starts(id))
    chats.setSquadGuard((conversation) => squads.guardMember(conversation))
    chats.setCapacity({ maxConcurrentAgents: 20, agentConcurrency: { claude: 10 } }, () => { squads.tick(); calls.tick() })
    daemon.deliver = (event) => {
      if (event.event === 'data') chats.handleData(event)
      else if (event.event === 'exit') chats.handleExit(event.sessionId, event.exitCode)
      else chats.handleStderr(event.sessionId, event.data)
    }
    squad = squads.create({ name: 'Delivery', leaderId: '11111111-1111-4111-8111-111111111111', members: [
      { id: '11111111-1111-4111-8111-111111111111', name: 'Leader', agent: 'claude', capability: 'readOnly' },
      { id: '22222222-2222-4222-8222-222222222222', name: 'Developer', agent: 'claude', capability: 'develop' }
    ] })
    parentId = (await chats.create('claude', [repo], false, { permissionMode: 'auto' })).id
  })
  afterEach(async () => {
    await calls.close(); await squads.close(); await profiles.close()
    projects.close(); conversationStore.close(); tasks.close(); rmSync(root, { recursive: true, force: true })
  })
  const dispatch = () => calls.dispatch(parentId, squad.id, 'Implement feature and verify', 'feature-1')
  it('lists a legacy team with an unsupported read-only lead as unavailable and refuses to dispatch it', async () => {
    const legacyStore = new SquadStore(db)
    try {
      legacyStore.update(squad.id, { ...squad, members: squad.members.map((member) =>
        member.id === squad.leaderId ? { ...member, agent: 'gemini' } : member) })
    } finally { legacyStore.close() }
    const reason = expect.stringContaining('队长「Leader」使用的 Gemini CLI 不支持只读模式')
    expect(calls.targets(parentId)).toEqual([expect.objectContaining({ reason, permissionMode: null })])
    await expect(dispatch()).rejects.toMatchObject({ reason: 'squad-call-forbidden', message: reason })
    expect(store.list()).toEqual([])
    expect(tasks.list()).toEqual([])
  })

  it('creates one linked task, freezes the roster and starts from the actual caller commit', async () => {
    const call = await dispatch()
    squads.update(squad.id, { ...squad, name: 'Edited' })
    expect((await dispatch()).id).toBe(call.id)
    await expect(calls.dispatch(parentId, squad.id, 'Different work', 'feature-1')).rejects.toMatchObject({ reason: 'invalid-params' })
    await waitFor(() => store.get(call.id).state === 'running')
    const task = taskService.get(call.taskId)
    const run = squads.runs(task.id)[0]!
    expect(tasks.list()).toHaveLength(1)
    expect(run.squad.name).toBe('Delivery')
    expect(run.permissionMode).toBe(call.permissionMode)
    expect(task.repos[0]?.start?.commit).toBe(git(repo, 'rev-parse', 'HEAD'))
    expect(readFileSync(path.join(task.repos[0]!.worktreePath!, 'feature.txt'), 'utf8')).toBe('current feature')
    expect(chats.get(run.leaderConversationId!).workspaceReadOnly).toBe(true)
    expect(task.repos[0]!.worktreePath).not.toBe(repo)
  })
  it('rolls back a duplicate task-and-call transaction', async () => {
    const call = await dispatch()
    expect(() => tasks.create('Duplicate', {}, store.link({ ...call, id: randomUUID(), taskId: randomUUID() }))).toThrow()
    expect(tasks.list()).toHaveLength(1)
    expect(store.list()).toHaveLength(1)
  })
  it('isolates multiple writable repositories while preserving read-only references', async () => {
    const other = path.join(root, 'other'); mkdirSync(other)
    git(other, 'init', '-q'); writeFileSync(path.join(other, 'other.txt'), 'other'); commit(other)
    const reference = path.join(root, 'reference'); mkdirSync(reference)
    const parent = await chats.create('claude', [repo, other], false, { permissionMode: 'ask', referencePaths: [reference] })
    const call = await calls.dispatch(parent.id, squad.id, 'Across repositories', 'multi')
    await waitFor(() => store.get(call.id).state === 'running')
    const repos = taskService.get(call.taskId).repos
    expect(repos).toHaveLength(3)
    expect(repos.filter((entry) => !entry.reference).every((entry) => entry.worktreePath && entry.worktreePath !== entry.path)).toBe(true)
    expect(repos.find((entry) => entry.path === reference)).toMatchObject({ reference: true, worktreePath: null, branch: null })
  })
  it('does not silently change a queued call to a newer source commit', async () => {
    chats.setCapacity({ maxConcurrentAgents: 1 }, () => calls.tick())
    const call = await dispatch()
    expect(store.get(call.id).state).toBe('queued')
    writeFileSync(path.join(repo, 'later.txt'), 'later'); commit(repo)
    chats.setCapacity({ maxConcurrentAgents: 20 }, () => calls.tick())
    await waitFor(() => store.get(call.id).state === 'failed')
    expect(store.get(call.id).error).toContain('提交已改变')
    expect(tasks.list()).toHaveLength(1)
    expect(taskService.get(call.taskId).repos[0]?.worktreePath).toBeNull()
  })
  it('downgrades queued permissions when the parent becomes more restrictive', async () => {
    chats.setCapacity({ maxConcurrentAgents: 1 }, () => calls.tick())
    const call = await dispatch()
    await chats.setOption(parentId, 'permissionMode', 'ask')
    chats.setCapacity({ maxConcurrentAgents: 20 }, () => calls.tick())
    await waitFor(() => store.get(call.id).state === 'running')
    expect(squads.runs(call.taskId)[0]?.permissionMode).toBe('ask')
    expect(store.get(call.id).permissionMode).toBe('ask')
  })
  it.each(['ask', 'acceptEdits', 'bypass'])('passes the parent %s mode to developers while keeping the leader read-only', async (permissionMode) => {
    const parent = await chats.create('claude', [repo], true, { permissionMode })
    const call = await calls.dispatch(parent.id, squad.id, 'Implement feature', 'inherit')
    await waitFor(() => store.get(call.id).state === 'running')
    const run = squads.runs(call.taskId)[0]!
    const leader = chats.get(run.leaderConversationId!)
    expect(leader.workspaceReadOnly).toBe(true)
    expect(chats.allowsBypass(leader.id)).toBe(false)
    await squads.dispatch(leader.id, squad.members[1]!.id, 'Implement the feature', 'develop')
    daemon.emit(leader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'running')
    const work = squads.runs(call.taskId)[0]!.works[0]!
    const developer = chats.get(work.conversationId!)
    expect(developer.workspaceReadOnly).toBe(false)
    expect(developer.chatOptions?.permissionMode).toBe(permissionMode)
    expect(chats.allowsBypass(developer.id)).toBe(permissionMode === 'bypass')
    if (permissionMode === 'bypass') expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--allow-dangerously-skip-permissions', '--permission-mode', 'bypassPermissions']))
  })
  it('takes a running team along when the calling conversation switches mode, until the run is switched itself', async () => {
    const call = await dispatch()
    await waitFor(() => store.get(call.id).state === 'running')
    const leader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)
    await squads.dispatch(leader.id, squad.members[1]!.id, 'Implement the feature', 'develop')
    daemon.emit(leader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'running')
    const developer = squads.runs(call.taskId)[0]!.works[0]!.conversationId!
    expect(chats.get(developer).chatOptions?.permissionMode).toBe('acceptEdits')

    await chats.setOption(parentId, 'permissionMode', 'ask')
    await waitFor(() => chats.get(developer).chatOptions?.permissionMode === 'ask')
    expect(store.get(call.id).permissionMode).toBe('ask')
    expect(squads.runs(call.taskId)[0]?.permissionMode).toBe('ask')
    expect(chats.get(leader.id).workspaceReadOnly).toBe(true)

    await squads.setPermissionMode(squads.runs(call.taskId)[0]!.id, 'acceptEdits')
    calls.tick()
    await calls.reconcile()
    expect(squads.runs(call.taskId)[0]?.permissionMode).toBe('acceptEdits')
  })

  it('dynamically inherits parent bypass into a running team, keeps active non-bypass CLI truthful, and matches new delegations', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'acceptEdits' })
    const call = await calls.dispatch(parent.id, squad.id, 'Implement feature', 'dynamic-bypass')
    await waitFor(() => store.get(call.id).state === 'running')
    const runId = squads.runs(call.taskId)[0]!.id
    expect(store.get(call.id)).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
    expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
    expect(squadModes(squads.runs(call.taskId)[0]!.squad, squads.runs(call.taskId)[0]!.allowBypass)).not.toContain('bypass')
    await expect(squads.setPermissionMode(runId, 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })

    const leader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)
    await squads.dispatch(leader.id, squad.members[1]!.id, 'First step', 'develop')
    daemon.emit(leader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'running')
    const firstDevId = squads.runs(call.taskId)[0]!.works[0]!.conversationId!
    expect(chats.allowsBypass(firstDevId)).toBe(false)
    expect(daemon.spawns.at(-1)?.args).not.toContain('--allow-dangerously-skip-permissions')

    // Member enters approval wait before parent grants bypass.
    daemon.emit(chats.get(firstDevId).sessionId!, { type: 'control_request', request_id: 'dev-approval', request: {
      subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'pnpm test' }, tool_use_id: 'bash-1'
    } })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'awaiting')

    await chats.setOption(parent.id, 'permissionMode', 'bypass')
    await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'bypass' && squads.runs(call.taskId)[0]?.allowBypass === true)
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.permissionSync === 'restartRequired')
    expect(store.get(call.id)).toMatchObject({ permissionMode: 'bypass', allowBypass: true })
    expect(squadModes(squads.runs(call.taskId)[0]!.squad, squads.runs(call.taskId)[0]!.allowBypass)).toContain('bypass')
    // Active CLI started without --allow-dangerously-skip-permissions is not killed or falsely marked bypass.
    expect(squads.runs(call.taskId)[0]?.works[0]).toMatchObject({ state: 'awaiting', permissionMode: 'acceptEdits', permissionSync: 'restartRequired' })
    expect(chats.get(firstDevId).chatOptions?.permissionMode).toBe('acceptEdits')
    expect(daemon.killed.some((entry) => entry.sessionId === chats.get(firstDevId).sessionId)).toBe(false)
    expect(chats.get(leader.id).workspaceReadOnly).toBe(true)
    expect(chats.allowsBypass(leader.id)).toBe(false)

    // Existing approval flow still unblocks the waiting developer cleanly.
    await chats.respond(firstDevId, 'dev-approval', { decision: 'allow' })
    daemon.emit(chats.get(firstDevId).sessionId!, { type: 'assistant', uuid: 'a-1', message: { id: 'm-1', content: [{ type: 'text', text: 'first done' }] }, parent_tool_use_id: null })
    daemon.emit(chats.get(firstDevId).sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'first done', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.delivered === true)
    expect(squads.runs(call.taskId)[0]?.works[0]).toMatchObject({ state: 'completed', permissionSync: null })

    // Next develop work starts in bypass; a subsequent read-only work still stays read-only with allowBypass false.
    const nextLeader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)
    await squads.dispatch(nextLeader.id, squad.members[1]!.id, 'Second step', 'develop')
    daemon.emit(nextLeader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated again', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[1]?.state === 'running')
    const secondWork = squads.runs(call.taskId)[0]!.works[1]!
    const secondDev = chats.get(secondWork.conversationId!)
    expect(secondWork).toMatchObject({ permissionMode: 'bypass', permissionSync: null })
    expect(secondDev.chatOptions?.permissionMode).toBe('bypass')
    expect(chats.allowsBypass(secondDev.id)).toBe(true)
    expect(daemon.spawns.some((spawn) => spawn.args.includes('--allow-dangerously-skip-permissions') && spawn.args.includes('bypassPermissions'))).toBe(true)

    // A newly dispatched team from the same parent inherits the exact same permission policy.
    const newer = await calls.dispatch(parent.id, squad.id, 'Second delegation', 'dynamic-bypass-new')
    await waitFor(() => store.get(newer.id).state === 'running')
    expect(store.get(newer.id)).toMatchObject({ permissionMode: 'bypass', allowBypass: true })
    expect(squads.runs(newer.taskId)[0]).toMatchObject({ permissionMode: 'bypass', allowBypass: true })

    // Switching parent back down to acceptEdits downgrades the run, revokes allowBypass, and live-switches the bypass-capable developer.
    await chats.setOption(parent.id, 'permissionMode', 'acceptEdits')
    await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'acceptEdits' && squads.runs(call.taskId)[0]?.allowBypass === false)
    await waitFor(() => chats.get(secondDev.id).chatOptions?.permissionMode === 'acceptEdits')
    expect(store.get(call.id)).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
    expect(squads.runs(call.taskId)[0]?.works[1]).toMatchObject({ permissionMode: 'acceptEdits', permissionSync: null })
    await expect(squads.setPermissionMode(runId, 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })

    // Read-only work dispatched after bypass inheritance stays strictly read-only with allowBypass false.
    await chats.setOption(parent.id, 'permissionMode', 'bypass')
    await waitFor(() => squads.runs(call.taskId)[0]?.allowBypass === true)
    daemon.emit(secondDev.sessionId!, { type: 'assistant', uuid: 'a-2', message: { id: 'm-2', content: [{ type: 'text', text: 'second done' }] }, parent_tool_use_id: null })
    daemon.emit(secondDev.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'second done', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[1]?.delivered === true)
    const reviewLeader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)
    await squads.dispatch(reviewLeader.id, squad.members[1]!.id, 'Read-only check', 'readOnly')
    daemon.emit(reviewLeader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated review', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[2]?.state === 'running')
    const reviewWork = squads.runs(call.taskId)[0]!.works[2]!
    const reviewer = chats.get(reviewWork.conversationId!)
    expect(reviewWork).toMatchObject({ capability: 'readOnly', permissionMode: null, permissionSync: null })
    expect(reviewer.workspaceReadOnly).toBe(true)
    expect(chats.allowsBypass(reviewer.id)).toBe(false)
  })

  it('inherits parent bypass while paused and applies it when resumed', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'acceptEdits' })
    const call = await calls.dispatch(parent.id, squad.id, 'Paused work', 'paused-bypass')
    await waitFor(() => store.get(call.id).state === 'running')
    const runId = squads.runs(call.taskId)[0]!.id
    await squads.control(runId, 'stop')
    await waitFor(() => store.get(call.id).state === 'paused')

    await chats.setOption(parent.id, 'permissionMode', 'bypass')
    await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'bypass' && squads.runs(call.taskId)[0]?.allowBypass === true)
    expect(store.get(call.id)).toMatchObject({ state: 'paused', permissionMode: 'bypass', allowBypass: true })

    await squads.control(runId, 'resume')
    await waitFor(() => squads.runs(call.taskId)[0]?.state === 'running')
    const leader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)
    await squads.dispatch(leader.id, squad.members[1]!.id, 'Run after resume', 'develop')
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'running')
    const developer = chats.get(squads.runs(call.taskId)[0]!.works[0]!.conversationId!)
    expect(developer.chatOptions?.permissionMode).toBe('bypass')
    expect(chats.allowsBypass(developer.id)).toBe(true)
    expect(daemon.spawns.at(-1)?.args).toEqual(expect.arrayContaining(['--allow-dangerously-skip-permissions', '--permission-mode', 'bypassPermissions']))
  })

  it('preserves manual team switches after inheriting bypass and revokes bypass when parent changes or loses allowance', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'acceptEdits' })
    const call = await calls.dispatch(parent.id, squad.id, 'Interactive team', 'manual-vs-parent')
    await waitFor(() => store.get(call.id).state === 'running')
    const runId = squads.runs(call.taskId)[0]!.id

    await chats.setOption(parent.id, 'permissionMode', 'bypass')
    await waitFor(() => squads.runs(call.taskId)[0]?.allowBypass === true && squads.runs(call.taskId)[0]?.permissionMode === 'bypass')

    // User manually lowers the team in the team panel while parent stays in bypass.
    await squads.setPermissionMode(runId, 'acceptEdits')
    calls.tick()
    await calls.reconcile()
    expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: true })

    // User can still switch back to bypass manually while parent authorizes bypass.
    await squads.setPermissionMode(runId, 'bypass')
    expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'bypass', allowBypass: true })

    // Lower manually again, then revoke parent bypass allowance: run.allowBypass must drop to false.
    await squads.setPermissionMode(runId, 'acceptEdits')
    conversationStore.setChatOptions(parent.id, { allowBypass: false })
    await calls.reconcile()
    await waitFor(() => squads.runs(call.taskId)[0]?.allowBypass === false)
    expect(store.get(call.id)).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
    expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
    await expect(squads.setPermissionMode(runId, 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
  })

  it('never grants bypass to a running team when the parent conversation lacks bypass authorization', async () => {
    const parent = await chats.create('claude', [repo], false, { permissionMode: 'acceptEdits' })
    const call = await calls.dispatch(parent.id, squad.id, 'No bypass', 'unauthorized-parent')
    await waitFor(() => store.get(call.id).state === 'running')
    await expect(chats.setOption(parent.id, 'permissionMode', 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })

    conversationStore.setChatOptions(parent.id, { permissionMode: 'bypass' })
    await calls.reconcile()
    expect(store.get(call.id)).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
    expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
  })

  it('handles TRAE developer awaiting approval when parent switches to bypass, then launches next work in bypass', async () => {
    const prepare = vi.spyOn(adapterOf('trae').launch!, 'prepare').mockResolvedValue({ command: 'traecli' })
    try {
      const traeSquad = squads.create({ name: 'TRAE Delivery', leaderId: '55555555-5555-4555-8555-555555555555', members: [
        { id: '55555555-5555-4555-8555-555555555555', name: 'Leader', agent: 'claude', capability: 'readOnly' },
        { id: '66666666-6666-4666-8666-666666666666', name: 'TraeDev', agent: 'trae', capability: 'develop' }
      ] })
      const parent = await chats.create('claude', [repo], true, { permissionMode: 'acceptEdits' })
      const call = await calls.dispatch(parent.id, traeSquad.id, 'Run checks on Windows', 'trae-bypass')
      await waitFor(() => store.get(call.id).state === 'running')
      const runId = squads.runs(call.taskId)[0]!.id
      const leader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)

      const openTrae = async (sessionId: string, expectedInitialMode?: string) => {
        const sent = (method: string) => daemon.written(sessionId).find((frame) => typeof frame === 'object' && frame !== null && Reflect.get(frame, 'method') === method)
        await waitFor(() => Boolean(sent('initialize')))
        daemon.emit(sessionId, { jsonrpc: '2.0', id: 'trae-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
        await waitFor(() => Boolean(sent('session/new')))
        daemon.emit(sessionId, { jsonrpc: '2.0', id: 'trae-session', result: {
          sessionId: `trae-sess-${sessionId}`,
          configOptions: [{ type: 'select', id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: [
            { value: 'default', name: 'Workspace Edit' }, { value: 'plan', name: 'Plan' },
            { value: 'auto', name: 'Auto' }, { value: 'bypass_permissions', name: 'Full Access' }
          ] }]
        } })
        if (expectedInitialMode) {
          await waitFor(() => Boolean(sent('session/set_config_option')))
          const setMode = sent('session/set_config_option')
          const modeParams = typeof setMode === 'object' && setMode !== null ? Reflect.get(setMode, 'params') : null
          const modeValue = typeof modeParams === 'object' && modeParams !== null ? Reflect.get(modeParams, 'value') : null
          const setModeId = typeof setMode === 'object' && setMode !== null ? Reflect.get(setMode, 'id') : null
          expect(modeValue).toBe(expectedInitialMode)
          daemon.emit(sessionId, { jsonrpc: '2.0', id: setModeId, result: {
            configOptions: [{ type: 'select', id: 'mode', name: 'Mode', category: 'mode', currentValue: expectedInitialMode, options: [
              { value: 'default', name: 'Workspace Edit' }, { value: 'plan', name: 'Plan' },
              { value: 'auto', name: 'Auto' }, { value: 'bypass_permissions', name: 'Full Access' }
            ] }]
          } })
        }
      }

      await squads.dispatch(leader.id, traeSquad.members[1]!.id, 'Inspect files', 'develop')
      const firstSession = `pipe-${daemon.spawns.length + 1}`
      daemon.emit(leader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated', terminal_reason: 'completed', duration_ms: 5 })
      await openTrae(firstSession)
      await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'running')
      const firstDevId = squads.runs(call.taskId)[0]!.works[0]!.conversationId!
      const firstPrompt = daemon.written(firstSession).find((frame) => typeof frame === 'object' && frame !== null && Reflect.get(frame, 'method') === 'session/prompt')
      const firstPromptId = typeof firstPrompt === 'object' && firstPrompt !== null ? Reflect.get(firstPrompt, 'id') : null

      // TRAE enters Windows PowerShell command approval.
      daemon.emit(firstSession, { jsonrpc: '2.0', id: 42, method: 'session/request_permission', params: {
        sessionId: `trae-sess-${firstSession}`,
        toolCall: { toolCallId: 'ps-1', title: 'Get-ChildItem src', kind: 'execute', rawInput: { command: 'Get-ChildItem src', threadId: 't1' } },
        options: [{ optionId: 'approved', name: 'Allow', kind: 'allow_once' }, { optionId: 'abort', name: 'Reject', kind: 'reject_once' }]
      } })
      await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'awaiting')

      // User grants bypass in main session.
      await chats.setOption(parent.id, 'permissionMode', 'bypass')
      await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'bypass' && squads.runs(call.taskId)[0]?.allowBypass === true)
      await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.permissionSync === 'afterTurn')
      expect(squads.runs(call.taskId)[0]?.works[0]).toMatchObject({ state: 'awaiting', permissionMode: 'acceptEdits', permissionSync: 'afterTurn' })
      expect(chats.get(firstDevId).chatOptions?.permissionMode).toBe('acceptEdits')
      expect(daemon.written(firstSession).filter((frame) => JSON.stringify(frame).includes('session/set_config_option'))).toEqual([])

      // Existing approval unblocks TRAE without breaking the protocol.
      const approval = chats.chatPage(firstDevId).items.find((item) => item.kind === 'approval' && item.resolution === null)
      if (approval?.kind !== 'approval') throw new Error('expected pending approval')
      await chats.respond(firstDevId, approval.requestId, { decision: 'allow', choice: 'approved' })
      daemon.emit(firstSession, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: `trae-sess-${firstSession}`, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'inspected' } } } })
      daemon.emit(firstSession, { jsonrpc: '2.0', id: firstPromptId, result: { stopReason: 'end_turn' } })
      await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.delivered === true)

      // Next TRAE develop work starts directly in bypass_permissions.
      const nextLeader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)
      await squads.dispatch(nextLeader.id, traeSquad.members[1]!.id, 'Finish fix', 'develop')
      const secondSession = `pipe-${daemon.spawns.length + 1}`
      daemon.emit(nextLeader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated 2', terminal_reason: 'completed', duration_ms: 5 })
      await openTrae(secondSession, 'bypass_permissions')
      await waitFor(() => squads.runs(call.taskId)[0]?.works[1]?.state === 'running')
      expect(squads.runs(call.taskId)[0]?.works[1]).toMatchObject({ permissionMode: 'bypass', permissionSync: null })

      // Switching parent down to ask (unsupported by TRAE) keeps target ask without escalating to acceptEdits,
      // revokes bypass, reports unsupported on the running TRAE work, and blocks new develop dispatches until resolved.
      await chats.setOption(parent.id, 'permissionMode', 'ask')
      await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'ask' && squads.runs(call.taskId)[0]?.allowBypass === false)
      expect(squads.runs(call.taskId)[0]?.works[1]).toMatchObject({ permissionMode: 'bypass', permissionSync: 'unsupported' })
      await expect(squads.setPermissionMode(runId, 'bypass')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
      await expect(squads.dispatch(nextLeader.id, traeSquad.members[1]!.id, 'Should stay blocked', 'develop')).rejects.toMatchObject({ reason: 'chat-option-invalid' })

      // Explicitly selecting a supported non-bypass mode on the team panel unblocks develop work without restoring bypass.
      await squads.setPermissionMode(runId, 'acceptEdits')
      expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
      await squads.dispatch(nextLeader.id, traeSquad.members[1]!.id, 'Explicitly accepted edit work', 'develop')
      expect(squads.runs(call.taskId)[0]?.works[2]?.state).toBe('queued')
    } finally {
      prepare.mockRestore()
    }
  })

  it('does not escalate mixed TRAE + Kimi squads to auto when parent downgrades to ask, and unblocks once parent permits auto', async () => {
    const traePrepare = vi.spyOn(adapterOf('trae').launch!, 'prepare').mockResolvedValue({ command: 'traecli' })
    const kimiPrepare = vi.spyOn(adapterOf('kimi').launch!, 'prepare').mockResolvedValue({ command: 'kimi' })
    try {
      daemon.models = daemon.models.map((model) => ({ ...model, supportsAutoMode: true }))
      const mixedSquad = squads.create({ name: 'Mixed Delivery', leaderId: '77777777-7777-4777-8777-777777777777', members: [
        { id: '77777777-7777-4777-8777-777777777777', name: 'Leader', agent: 'claude', capability: 'readOnly' },
        { id: '88888888-8888-4888-8888-888888888888', name: 'TraeDev', agent: 'trae', capability: 'develop' },
        { id: '99999999-9999-4999-8999-999999999999', name: 'KimiDev', agent: 'kimi', capability: 'develop' }
      ] })
      const parent = await chats.create('claude', [repo], true, { permissionMode: 'bypass' })
      const call = await calls.dispatch(parent.id, mixedSquad.id, 'Mixed check', 'mixed-downgrade')
      await waitFor(() => store.get(call.id).state === 'running')
      const run = squads.runs(call.taskId)[0]!
      const leader = chats.get(run.leaderConversationId!)

      // Queue a develop work while leader is still busy, then downgrade parent to ask before leader finishes.
      await squads.dispatch(leader.id, mixedSquad.members[1]!.id, 'Blocked work', 'develop')
      await chats.setOption(parent.id, 'permissionMode', 'ask')
      await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'ask' && squads.runs(call.taskId)[0]?.allowBypass === false)
      const spawnsBefore = daemon.spawns.length
      daemon.emit(leader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'done', terminal_reason: 'completed', duration_ms: 5 })
      await new Promise((resolve) => setTimeout(resolve, 60))

      // Must NOT escalate to auto (the only common non-bypass mode of TRAE + Kimi); queued develop work stays blocked.
      expect(squads.runs(call.taskId)[0]?.permissionMode).toBe('ask')
      expect(squads.runs(call.taskId)[0]?.works[0]?.state).toBe('queued')
      expect(daemon.spawns.length).toBe(spawnsBefore)
      expect(squads.awaiting(call.taskId)).toBe(true)

      // Switching parent to auto unblocks the queued develop work.
      await chats.setOption(parent.id, 'permissionMode', 'auto')
      await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'auto')
      await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'starting')
    } finally {
      traePrepare.mockRestore()
      kimiPrepare.mockRestore()
    }
  })

  it('blocks new develop work while the parent enters plan mode and unblocks when the parent returns to writable', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'bypass' })
    const call = await calls.dispatch(parent.id, squad.id, 'Plan guard test', 'plan-guard')
    await waitFor(() => store.get(call.id).state === 'running')
    const leader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)

    // Queue a develop work, then put parent into plan mode before leader releases.
    await squads.dispatch(leader.id, squad.members[1]!.id, 'Queued develop', 'develop')
    await chats.setOption(parent.id, 'permissionMode', 'plan')
    await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'ask' && squads.runs(call.taskId)[0]?.allowBypass === false)
    await expect(squads.dispatch(leader.id, squad.members[1]!.id, 'Another develop', 'develop')).rejects.toMatchObject({ reason: 'chat-option-invalid' })
    const spawnsBefore = daemon.spawns.length
    daemon.emit(leader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'queued', terminal_reason: 'completed', duration_ms: 5 })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(squads.runs(call.taskId)[0]?.works[0]?.state).toBe('queued')
    expect(daemon.spawns.length).toBe(spawnsBefore)

    // Returning parent to ask (same mapped mode, no longer read-only) wakes and starts the queued develop work.
    await chats.setOption(parent.id, 'permissionMode', 'ask')
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'running')
    expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'ask', allowBypass: false })
  })

  it('aborts sending the first prompt and re-queues develop work if the parent downgrades while the member CLI is booting or awaiting gitGuard', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'bypass' })
    const call = await calls.dispatch(parent.id, squad.id, 'Boot race test', 'boot-race')
    await waitFor(() => store.get(call.id).state === 'running')
    const leader = chats.get(squads.runs(call.taskId)[0]!.leaderConversationId!)

    await squads.dispatch(leader.id, squad.members[1]!.id, 'Do not send in bypass after downgrade', 'develop')
    let gitGuardTriggered = false
    let interceptedSession: string | null = null
    chats.setGitGuard(async () => {
      if (gitGuardTriggered) return
      const work = squads.runs(call.taskId)[0]?.works[0]
      const sessionId = work?.conversationId ? chats.get(work.conversationId).sessionId : null
      if (!sessionId) return
      gitGuardTriggered = true
      interceptedSession = sessionId
      // Parent revokes bypass (switches to acceptEdits) while sendNow() is awaiting gitGuard, after continue() finished.
      await chats.setOption(parent.id, 'permissionMode', 'acceptEdits')
    })
    try {
      daemon.emit(leader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated', terminal_reason: 'completed', duration_ms: 5 })
      await waitFor(() => gitGuardTriggered && squads.runs(call.taskId)[0]?.permissionMode === 'acceptEdits' && squads.runs(call.taskId)[0]?.allowBypass === false)
      // The aborted bypass session was stopped before any user prompt went out, and the re-queued work restarted without bypass.
      expect(interceptedSession).toBeTruthy()
      expect(daemon.killed.some((entry) => entry.sessionId === interceptedSession)).toBe(true)
      expect(daemon.written(interceptedSession!).some((frame) => typeof frame === 'object' && frame !== null && Reflect.get(frame, 'type') === 'user')).toBe(false)
      await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'running')
      const restartedId = squads.runs(call.taskId)[0]!.works[0]!.conversationId!
      expect(chats.get(restartedId).sessionId).not.toBe(interceptedSession)
      expect(daemon.spawns.at(-1)?.args).not.toContain('--allow-dangerously-skip-permissions')
    } finally {
      chats.setGitGuard(async () => {})
    }
  })

  it('commits call permission only once the run accepts it so an interrupted sync recovers on reconcile, and converges rapid switches', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'acceptEdits' })
    const call = await calls.dispatch(parent.id, squad.id, 'Restart window test', 'restart-window')
    await waitFor(() => store.get(call.id).state === 'running')

    // Simulate core crashing/failing before syncParentPermission commits the run.
    const failOnce = vi.spyOn(squads, 'syncParentPermission').mockRejectedValueOnce(new Error('core restarting'))
    await chats.setOption(parent.id, 'permissionMode', 'ask')
    await waitFor(() => failOnce.mock.calls.length === 1)
    // Because the run did not commit, call still records acceptEdits rather than silently swallowing ask.
    expect(store.get(call.id).permissionMode).toBe('acceptEdits')
    failOnce.mockRestore()

    // Reconcile after restart detects the unconsumed parent change and applies ask.
    await calls.reconcile()
    await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'ask' && store.get(call.id).permissionMode === 'ask')

    // Rapid parent switches acceptEdits -> bypass -> ask converge to the final state.
    await chats.setOption(parent.id, 'permissionMode', 'bypass')
    await chats.setOption(parent.id, 'permissionMode', 'ask')
    await waitFor(() => squads.runs(call.taskId)[0]?.permissionMode === 'ask' && squads.runs(call.taskId)[0]?.allowBypass === false && store.get(call.id).permissionMode === 'ask')
  })
  it('inherits a newly selected bypass mode when a queued team starts', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'ask' })
    chats.setCapacity({ maxConcurrentAgents: 1 }, () => calls.tick())
    const call = await calls.dispatch(parent.id, squad.id, 'Implement feature', 'queued-bypass')
    expect(store.get(call.id).state).toBe('queued')
    await chats.setOption(parent.id, 'permissionMode', 'bypass')
    chats.setCapacity({ maxConcurrentAgents: 20 }, () => calls.tick())
    await waitFor(() => store.get(call.id).state === 'running')
    expect(store.get(call.id)).toMatchObject({ permissionMode: 'bypass', allowBypass: true })
    expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'bypass', allowBypass: true })
  })
  it('does not keep bypass permission after the parent allowance is revoked', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'bypass' })
    chats.setCapacity({ maxConcurrentAgents: 1 }, () => calls.tick())
    const call = await calls.dispatch(parent.id, squad.id, 'Implement feature', 'revoke-bypass')
    conversationStore.setChatOptions(parent.id, { allowBypass: false })
    chats.setCapacity({ maxConcurrentAgents: 20 }, () => calls.tick())
    await waitFor(() => store.get(call.id).state === 'running')
    expect(store.get(call.id)).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
    expect(squads.runs(call.taskId)[0]).toMatchObject({ permissionMode: 'acceptEdits', allowBypass: false })
  })
  it('keeps review work read-only when the parent allows everything', async () => {
    const parent = await chats.create('claude', [repo], true, { permissionMode: 'bypass' })
    const call = await calls.dispatch(parent.id, squad.id, 'Review feature', 'review-bypass')
    await waitFor(() => store.get(call.id).state === 'running')
    const run = squads.runs(call.taskId)[0]!
    const leader = chats.get(run.leaderConversationId!)
    await squads.dispatch(leader.id, squad.members[1]!.id, 'Review only', 'readOnly')
    daemon.emit(leader.sessionId!, { type: 'result', subtype: 'success', is_error: false, result: 'delegated', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => squads.runs(call.taskId)[0]?.works[0]?.state === 'running')
    const reviewer = chats.get(squads.runs(call.taskId)[0]!.works[0]!.conversationId!)
    expect(reviewer.workspaceReadOnly).toBe(true)
    expect(reviewer.chatOptions?.permissionMode).toBe('ask')
    expect(daemon.spawns.at(-1)?.args).not.toContain('--allow-dangerously-skip-permissions')
  })
  it('rejects untracked edits without leaving a task or a call', async () => {
    writeFileSync(path.join(repo, 'draft.txt'), 'uncommitted')
    await expect(dispatch()).rejects.toMatchObject({ reason: 'delegation-dirty' })
    expect(tasks.list()).toHaveLength(0); expect(store.list()).toHaveLength(0)
  })
  it('does not expand planning permissions or permit delegation from a channel', async () => {
    await chats.setOption(parentId, 'permissionMode', 'plan')
    expect(calls.targets(parentId)[0]?.reason).toContain('规划')
    await expect(dispatch()).rejects.toMatchObject({ reason: 'squad-call-forbidden' })
    conversationStore.setChannel(parentId, { channelId: squad.id, platform: 'slack', asker: 'u', place: 'p' })
    expect(calls.targets(parentId)).toEqual([])
    await expect(dispatch()).rejects.toMatchObject({ reason: 'squad-call-forbidden' })
  })
  it('requires an explicit team allow-list on a configured agent', async () => {
    const profile = profiles.save({ name: 'Role', agent: 'claude', capability: 'develop', audience: 'both' })
    const parent = await chats.create('claude', [repo], false, { profile, permissionMode: 'ask' })
    expect(calls.targets(parent.id)).toEqual([])
    const allowed = profiles.save({ ...profile, callableSquads: [squad.id] }, profile.id)
    const another = await chats.create('claude', [repo], false, { profile: allowed, permissionMode: 'ask' })
    expect(calls.targets(another.id).map((entry) => entry.squad.id)).toEqual([squad.id])
  })
  it.each(['auto', 'plan', 'bypass'] as const)('previews the same teams and restrictions for a %s draft', async (permissionMode) => {
    const parent = await chats.create('claude', [repo], true, { permissionMode })
    const before = chats.listAll().length
    expect(calls.draftTargets({ permissionMode, allowBypass: true })).toEqual(calls.targets(parent.id))
    expect(chats.listAll()).toHaveLength(before)
    expect(tasks.list()).toHaveLength(0)
    exhausted = true
    expect(calls.draftTargets({ permissionMode, allowBypass: true })[0]?.reason).toBe('队长的额度已用完')
  })
  it('applies a draft profile team allow-list and read-only restriction', async () => {
    const profile = profiles.save({ name: 'Planner', agent: 'claude', capability: 'readOnly', callableSquads: [squad.id] })
    const parent = await chats.create('claude', [repo], false, { profile, permissionMode: 'ask' })
    expect(calls.draftTargets({ profileId: profile.id, permissionMode: 'ask' })).toEqual(calls.targets(parent.id))
    expect(calls.draftTargets({ profileId: profile.id })[0]?.reason).toContain('规划')
    profiles.save({ ...profile, callableSquads: [] }, profile.id)
    expect(calls.draftTargets({ profileId: profile.id })).toEqual([])
  })
  it('rejects exhausted leaders before creating a task', async () => {
    exhausted = true
    await expect(dispatch()).rejects.toMatchObject({ reason: 'squad-call-forbidden' })
    expect(tasks.list()).toHaveLength(0)
  })
  it('requires committed work before review and exposes real branches in the result', async () => {
    const call = await dispatch()
    await waitFor(() => store.get(call.id).state === 'running')
    const task = taskService.get(call.taskId)
    const run = squads.runs(task.id)[0]!
    const workspace = task.repos[0]!.worktreePath!
    writeFileSync(path.join(workspace, 'result.txt'), 'implemented')
    await expect(calls.beforeFinish(run)).rejects.toMatchObject({ reason: 'squad-work-uncommitted' })
    commit(workspace)
    await squads.finish(run.leaderConversationId!, 'Implemented and tested')
    const session = chats.get(run.leaderConversationId!).sessionId!
    daemon.emit(session, { type: 'result', subtype: 'success', is_error: false, result: 'done', terminal_reason: 'completed', duration_ms: 5 })
    await waitFor(() => store.get(call.id).state === 'review')
    expect(store.get(call.id)).toMatchObject({ version: 1, deliveredVersion: 0, outcomes: [{ source: repo, outcome: { commits: 1, changes: 0 } }] })
    expect(taskService.get(task.id).status).toBe('review')
    expect(calls.deliverySource().pending(parentId)).toHaveLength(1)
    calls.list(parentId, true)
    expect(calls.deliverySource().pending(parentId)).toHaveLength(0)
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(call.sources[0]!.base)
    git(repo, 'merge', '--ff-only', store.get(call.id).outcomes[0]!.outcome.head!)
    expect(readFileSync(path.join(repo, 'result.txt'), 'utf8')).toBe('implemented')
    expect(taskService.get(task.id).status).toBe('review')
  })
  it('keeps the team task alive when the source conversation is archived or deleted', async () => {
    const call = await dispatch()
    await waitFor(() => store.get(call.id).state === 'running')
    await chats.setArchived(parentId, true)
    expect(taskService.get(call.taskId).status).toBe('running')
    await chats.delete(parentId)
    expect(taskService.get(call.taskId).status).toBe('running')
    expect(squads.runs(call.taskId)[0]?.state).toBe('running')
  })
  it('names the conversation that called a team, so what its saved agents note down is held as that conversation\'s would be', async () => {
    const reviewer = profiles.save({ name: 'Reviewer', agent: 'claude', capability: 'readOnly' })
    const led = squads.create({ name: 'Led', leaderId: '33333333-3333-4333-8333-333333333333', members: [
      { id: '33333333-3333-4333-8333-333333333333', name: 'Lead reviewer', agent: 'claude', capability: 'readOnly', profileId: reviewer.id },
      { id: '44444444-4444-4444-8444-444444444444', name: 'Builder', agent: 'claude', capability: 'develop' }
    ] })
    const memoryStore = new AgentMemoryStore(db)
    const memories = new AgentMemoryService(memoryStore, { chats, profiles, taskFromOutside: () => false, squadRun: (id) => squads.runOf(id), teamCaller: (taskId) => calls.callerOf(taskId), changed: () => {} })
    try {
      const call = await calls.dispatch(parentId, led.id, 'Review the feature', 'review-1')
      await waitFor(() => store.get(call.id).state === 'running')
      const leader = squads.runs(call.taskId)[0]!.leaderConversationId!
      expect(calls.callerOf(call.taskId)).toBe(parentId)
      expect(calls.callerOf(randomUUID())).toBeNull()
      expect(await memories.of(leader)).toMatchObject({ profileId: reviewer.id })
      const status = async (text: string) => (await memories.remember(leader, { text })).memory.status
      expect(await status('调用者有人看着')).toBe('active')
      // A scheduled run called it: nobody watches the team either.
      chats.markUnattended(parentId, 'acceptEdits', 'acceptEdits')
      expect(await status('调用者无人值守')).toBe('pending')
      chats.attend(parentId)
      expect(await status('调用者又有人看着')).toBe('active')
      // The caller read a page, and wrote the team's instructions from it.
      memories.readOutside(parentId)
      expect(await status('调用者读过网页')).toBe('pending')
      // The caller deleted, the team works on, with nothing left to say what it was told.
      memories.forgetConversation(parentId)
      expect(await status('标记去掉后')).toBe('active')
      await chats.delete(parentId)
      expect(calls.callerOf(call.taskId)).toBe(parentId)
      expect(await status('调用者已删除')).toBe('pending')
    } finally { memoryStore.close() }
  })
  it('cancels the task while retaining its worktree and branch', async () => {
    const call = await dispatch()
    await waitFor(() => store.get(call.id).state === 'running')
    const workspace = taskService.get(call.taskId).repos[0]!.worktreePath!
    await calls.cancel(parentId, call.id)
    expect(taskService.get(call.taskId).status).toBe('abandoned')
    expect(readFileSync(path.join(workspace, 'feature.txt'), 'utf8')).toBe('current feature')
    expect(store.get(call.id).state).toBe('cancelled')
  })
})
