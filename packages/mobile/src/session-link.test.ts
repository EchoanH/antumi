import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentCall, RpcError, base64Url, createRpcClient, encodeChatLink, encodePairingCode, MOBILE_PROTOCOL_VERSION, type Conversation, type Task } from '@antumi/protocol'
import type { MobileConnection, MobileConnectOptions } from '@antumi/protocol/mobile'
import type { NotificationTarget } from './conversation-notifications'

type ServiceEvent = { owner: number; type: 'started' | 'stopped' | 'network' }
const native = vi.hoisted(() => ({
  available: true, start: vi.fn(async (_owner: number) => true), stop: vi.fn(), later: vi.fn(),
  event: (_event: ServiceEvent) => {},
  listen(onEvent: (event: ServiceEvent) => void) { this.event = onEvent }
}))
const app = vi.hoisted(() => ({
  currentState: 'active' as string | null, listeners: new Set<(state: string) => void>(),
  addEventListener(_name: string, onChange: (state: string) => void) {
    this.listeners.add(onChange)
    return { remove: () => this.listeners.delete(onChange) }
  }
}))
const notices = vi.hoisted(() => ({
  available: true, show: vi.fn(), showFailure: vi.fn(), showTaskReview: vi.fn(), clear: vi.fn(), take: vi.fn(async (): Promise<NotificationTarget | null> => null),
  tap: () => {},
  listen(onTap: () => void) { this.tap = onTap; return { remove: () => { this.tap = () => {} } } }
}))
const pushNative = vi.hoisted(() => ({
  distributor: vi.fn((): string | null => null),
  failurePayloadVersion: vi.fn((): number | undefined => undefined),
  quotaEnabled: vi.fn(() => false),
  showQuota: vi.fn(),
  supportsTaskReview: vi.fn((): boolean | undefined => undefined),
  registration: vi.fn((): Record<string, unknown> | null => null),
  register: vi.fn(),
  stop: vi.fn(),
  unregister: vi.fn(),
  setOnScreen: vi.fn(),
  changed: (_event: { instance: string }) => {},
  addListener(_event: string, listener: (event: { instance: string }) => void) { this.changed = listener; return { remove() {} } }
}))
const transport = vi.hoisted(() => vi.fn<(options: MobileConnectOptions) => Promise<MobileConnection>>())
vi.mock('react-native', () => ({ AppState: app, Platform: { OS: 'android' } }))
vi.mock('expo', () => ({ requireOptionalNativeModule: (name: string) => name === 'AntumiPush' ? pushNative : null }))
vi.mock('expo-application', () => ({ nativeApplicationVersion: '0.1' }))
vi.mock('expo-device', () => ({ deviceName: 'Phone' }))
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }))
vi.mock('./android-connection', () => ({ androidNotices: notices, backgroundService: native, scheduleLink: native.later }))
vi.mock('@antumi/protocol/mobile', async (importOriginal) => ({ ...await importOriginal<typeof import('@antumi/protocol/mobile')>(), connectMobile: transport }))
vi.mock('./storage', () => ({
  DEFAULT_CONVERSATION_LIST: { view: 'status', sort: 'recent', folded: [] },
  phoneKey: vi.fn(async () => ({})), loadComputers: vi.fn(async () => []), loadSettings: vi.fn(async () => ({ lock: false, backgroundConnection: false, conversationAlerts: false })),
  readCache: vi.fn(async () => ({ conversations: [], chats: {} })), saveComputers: vi.fn(async () => {}), saveSettings: vi.fn(async () => {}),
  dropCache: vi.fn(), writeCache: vi.fn(async () => {})
}))

import { loadComputers, loadSettings, saveComputers, saveSettings } from './storage'

const computer = { key: base64Url.encode(new Uint8Array(32)), name: 'Computer', port: 8000, hosts: ['localhost'], bridges: [], deviceId: 'phone', access: 'view' as const, pairedAt: 1, lastOnlineAt: null }
const pairingCode = encodePairingCode({ v: MOBILE_PROTOCOL_VERSION, ...computer, pairing: 'pair', psk: computer.key })
const otherKey = base64Url.encode(new Uint8Array(32).fill(1))
const otherCode = encodePairingCode({ v: MOBILE_PROTOCOL_VERSION, ...computer, key: otherKey, pairing: 'other', psk: computer.key })
let session: typeof import('./session')

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function link() {
  const close = vi.fn()
  const call = vi.fn(async (_method?: string): Promise<unknown> => [])
  const ended = deferred<string>()
  const connection: MobileConnection = {
    welcome: { type: 'welcome', computer: computer.name, deviceId: 'phone', access: 'view', serverVersion: '0.1', features: [] },
    url: 'ws://localhost:8000/', close, startReceiving: vi.fn(), closed: ended.promise, on: () => () => {}, call: call as MobileConnection['call'], receive: vi.fn(), failAll: vi.fn()
  }
  return { connection, call, close, ended }
}

function foreground(state: 'active' | 'background') {
  app.currentState = state
  app.listeners.forEach((listener) => listener(state))
}

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  transport.mockReset()
  pushNative.distributor.mockReset()
  pushNative.registration.mockReset()
  pushNative.failurePayloadVersion.mockReset()
  pushNative.supportsTaskReview.mockReset()
  pushNative.quotaEnabled.mockReset()
  app.listeners.clear()
  app.currentState = 'active'
  native.later.mockImplementation((callback: () => void, delay: number) => {
    const handle = setTimeout(callback, delay)
    return () => clearTimeout(handle)
  })
  session = await import('./session')
})

it('keeps the phone project view and folded paths separate for each paired computer', async () => {
  await session.boot()
  session.useSession.setState({ current: computer.key })
  await session.setConversationList({ view: 'project' })
  await session.setConversationList({ sort: 'title', folded: ['project:/one/app'] })
  session.useSession.setState({ current: otherKey })
  await session.setConversationList({ view: 'status' })
  expect(session.useSession.getState().settings.conversationLists).toEqual({
    [computer.key]: { view: 'project', sort: 'title', folded: ['project:/one/app'] },
    [otherKey]: { view: 'status', sort: 'recent', folded: [] }
  })
  expect(saveSettings).toHaveBeenLastCalledWith(session.useSession.getState().settings)
})

describe('delegation progress on the phone', () => {
  const delegated = AgentCall.parse({
    id: '11111111-1111-4111-8111-111111111111', parentId: '22222222-2222-4222-8222-222222222222', conversationId: '33333333-3333-4333-8333-333333333333',
    profile: { id: '44444444-4444-4444-8444-444444444444', name: 'Reviewer', agent: 'codex', archivedAt: null, createdAt: 0, updatedAt: 0 },
    instruction: 'Review the changes', permissionMode: 'readOnly', readOnly: true, state: 'queued', createdAt: 1, updatedAt: 1,
    result: null, error: null, delivered: false
  })
  it('keeps a live change ahead of a delayed snapshot and stops receiving after leaving', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.connection.welcome.features.push('mobile-agent-calls')
    const listing = deferred<AgentCall[]>()
    phone.call.mockImplementation(async (method) => method === 'agentCalls.list' ? listing.promise : [])
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      if (method === 'agentCalls.list') {
        void listing.promise.then((result) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result })))
      } else rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: [] }))
    })
    const request = vi.spyOn(rpc, 'call')
    transport.mockResolvedValueOnce({ ...phone.connection, ...rpc })
    const change = (call: AgentCall) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'agentCalls.changed', params: { call } }))
    await session.connect(computer.key)
    const receive = vi.fn(), failed = vi.fn()
    const stop = session.watchAgentCalls(delegated.parentId, receive, failed)
    try {
      change({ ...delegated, parentId: delegated.id })
      expect(receive).not.toHaveBeenCalled()
      change({ ...delegated, state: 'running' })
      expect(receive).not.toHaveBeenCalled()
      listing.resolve([delegated])
      await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(1))
      expect(receive.mock.lastCall?.[0]).toEqual([{ ...delegated, state: 'running' }])
      expect(request).toHaveBeenCalledWith('agentCalls.list', { id: delegated.parentId })
      expect(failed).not.toHaveBeenCalled()
      change({ ...delegated, state: 'awaiting' })
      expect(receive.mock.lastCall?.[0]).toEqual([{ ...delegated, state: 'awaiting' }])
      stop()
      change({ ...delegated, state: 'completed' })
      expect(receive).toHaveBeenCalledTimes(2)
    } finally {
      await session.disconnect()
    }
  })

  it('ignores a late snapshot from a closed connection and reloads after reconnecting', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const old = link()
    old.connection.welcome.features.push('mobile-agent-calls')
    const listing = deferred<AgentCall[]>()
    old.call.mockImplementation(async (method) => method === 'agentCalls.list' ? listing.promise : [])
    transport.mockResolvedValueOnce(old.connection)
    await session.connect(computer.key)
    const receive = vi.fn(), failed = vi.fn()
    const stop = session.watchAgentCalls(delegated.parentId, receive, failed)
    await session.disconnect()
    listing.resolve([delegated])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(receive).not.toHaveBeenCalled()
    stop()
    const fresh = link()
    fresh.connection.welcome.features.push('mobile-agent-calls')
    fresh.call.mockImplementation(async (method) => method === 'agentCalls.list' ? [{ ...delegated, state: 'completed' }] : [])
    transport.mockResolvedValueOnce(fresh.connection)
    await session.connect(computer.key)
    const unsubscribe = session.watchAgentCalls(delegated.parentId, receive, failed)
    try {
      await vi.waitFor(() => expect(receive).toHaveBeenCalledWith([{ ...delegated, state: 'completed' }]))
    } finally {
      unsubscribe()
      await session.disconnect()
    }
  })

  it('reports a read failure without treating it as an empty list', async () => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    phone.connection.welcome.features.push('mobile-agent-calls')
    phone.call.mockImplementation(async (method) => {
      if (method === 'agentCalls.list') throw new Error('cannot read')
      return []
    })
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    const receive = vi.fn(), failed = vi.fn()
    const stop = session.watchAgentCalls(delegated.parentId, receive, failed)
    try {
      await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(expect.stringContaining('cannot read')))
      expect(receive).not.toHaveBeenCalled()
    } finally {
      stop()
      await session.disconnect()
    }
  })

  it('fetches a missing child before opening its chat and ignores a lookup after navigating away', async () => {
    const { push, reset, pop, useNavigation } = await import('./navigation')
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const phone = link()
    const child: Conversation = { id: delegated.conversationId, title: 'Reviewer', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 's', parentConversationId: delegated.parentId, createdAt: 1, updatedAt: 1 }
    phone.call.mockImplementation(async (method) => method === 'conversations.get' ? child : [])
    transport.mockResolvedValueOnce(phone.connection)
    await session.connect(computer.key)
    reset({ name: 'chat', id: delegated.parentId })
    push({ name: 'delegations', id: delegated.parentId })
    try {
      await session.openAgentCall(delegated)
      expect(session.useSession.getState().conversations[child.id]).toEqual(child)
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: child.id })
      pop()
      const lookup = deferred<Conversation>()
      phone.call.mockReturnValueOnce(lookup.promise)
      const opening = session.openAgentCall(delegated)
      pop()
      lookup.resolve(child)
      await opening
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: delegated.parentId })
      phone.call.mockRejectedValueOnce(new RpcError('gone', -32000, 'conversation-not-found'))
      await session.openAgentCall(delegated)
      expect(session.useSession.getState().notice).toBeTruthy()
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: delegated.parentId })
    } finally {
      await session.disconnect()
    }
  })
})

describe('local alerts while a push registration is unconfirmed', () => {
  const running: Conversation = {
    id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: 'Codex reply', titleLocked: false, agent: 'codex', workspacePath: '/work',
    projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
    chat: { turn: 'running' }, lastTurn: null
  }
  it.each([
    ['tells of a finished turn while the distributor has not answered', null],
    ['tells of a finished turn while the distributor needs action', { failed: 'ACTION_REQUIRED' }]
  ])('%s', async (_label, registration) => {
    pushNative.distributor.mockReturnValue('test-distributor')
    pushNative.registration.mockReturnValue(registration)
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    await session.setConversationAlerts(true)
    const { connection } = link()
    connection.welcome.features.push('mobile-push')
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      const result = method === 'conversations.list' ? [running] : method === 'mobile.pushKey' ? { key: computer.key } : []
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
    transport.mockResolvedValueOnce({ ...connection, ...rpc })
    await session.connect(computer.key)
    await new Promise((resolve) => setTimeout(resolve, 0))
    rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'conversations.changed',
      params: { conversation: { ...running, chat: { turn: 'idle' }, lastTurn: { stageId: 'stage', id: 't1', state: 'completed' } } } }))
    expect(notices.show).toHaveBeenCalledOnce()
    await session.disconnect()
  })
})

it('starts a conversation in a browsed folder and sends the first message with no recent projects', async () => {
  await session.boot()
  session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
  const phone = link()
  phone.connection.welcome.access = 'operate'
  phone.connection.welcome.features.push('mobile-project-folders')
  const folder = '/shared/new-project'
  const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
  phone.call.mockImplementation(async (method) => {
    if (method === 'mobile.projectFolders') return { path: '/shared', folders: [folder] }
    if (method === 'conversations.create') return { id, projectPaths: [folder], workspacePath: folder }
    return []
  })
  transport.mockResolvedValue(phone.connection)
  try {
    await session.connect(computer.key)
    expect(await session.recentProjects()).toEqual([])
    const listing = await session.projectFolders()
    expect(await session.startConversation({ agent: 'codex', projectPaths: listing.folders, text: 'First message', images: [], worktree: false, permissionMode: 'ask' })).toBe(id)
    expect(phone.call).toHaveBeenCalledWith('conversations.create', expect.objectContaining({ projectPaths: [folder] }))
    expect(phone.call).toHaveBeenCalledWith('conversations.send', expect.objectContaining({ id, text: 'First message' }))
  } finally {
    await session.disconnect()
  }
})

describe('sending from a task chat', () => {
  it.each([true, false])('prepares a stopped task through its owner when feature supported=%s', async (supported) => {
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    const phone = link()
    phone.connection.welcome.access = 'operate'
    if (supported) phone.connection.welcome.features.push('mobile-task-chat-resume')
    const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
    const conversation: Conversation = { id, taskId: 'task', title: 'Codex task', titleLocked: true, agent: 'codex', workspacePath: '/work', projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0 }
    phone.call.mockImplementation(async (method) => {
      if (method === 'conversations.list') return [conversation]
      if (method === 'conversations.continue') throw new RpcError('this conversation runs a task; go on from the task', -32000, 'task-conversation')
      if (method === 'tasks.resumeChat') return { id: 'task', conversationId: id, status: 'running' }
      if (method === 'conversations.send') return { ok: true }
      return []
    })
    transport.mockResolvedValue(phone.connection)
    try {
      await session.connect(computer.key)
      session.useSession.setState({ conversations: { [id]: conversation } })
      session.setDraft(id, () => ({ text: 'Reply only with ANTUMI_TEST', images: [] }))
      session.submitDraft(id)
      if (supported) {
        await vi.waitFor(() => expect(phone.call).toHaveBeenCalledWith('conversations.send', expect.objectContaining({ id, text: 'Reply only with ANTUMI_TEST' })))
        expect(phone.call).toHaveBeenCalledWith('tasks.resumeChat', { id: 'task' })
      } else {
        await vi.waitFor(() => expect(session.useSession.getState().drafts[id]?.text).toBe('Reply only with ANTUMI_TEST'))
        expect(phone.call).not.toHaveBeenCalledWith('conversations.send', expect.anything())
      }
      expect(phone.call).not.toHaveBeenCalledWith('conversations.continue', { id })
    } finally {
      await session.disconnect()
    }
  })
})

it('keeps an explicitly rejected message and its references when new images fill the input', async () => {
  const phone = link()
  phone.connection.welcome.access = 'operate'
  phone.connection.welcome.features.push('chat-references')
  const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
  const firstReply = deferred<never>()
  const image = (n: number) => ({ id: n.toString(16).padStart(64, '0') + '.png', width: 2, height: 2 })
  const original = { text: 'old.ts', images: [image(10)] }
  const current = { text: 'new.ts', images: Array.from({ length: 10 }, (_, i) => image(i)) }
  const reference = (text: string) => ({ start: 0, end: text.length, target: { kind: 'file' as const, path: '/work/' + text, relative: text } })
  let sends = 0
  phone.call.mockImplementation(async (method) => {
    if (method !== 'conversations.send') return []
    if (++sends === 1) return firstReply.promise
    return { ok: true }
  })
  await session.boot()
  session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
  transport.mockResolvedValue(phone.connection)
  try {
    await session.connect(computer.key)
    session.setDraft(id, () => ({ ...original, references: [reference(original.text)] }))
    session.submitDraft(id)
    await vi.waitFor(() => expect(sends).toBe(1))
    const ref = session.useSession.getState().deliveries[id]![0]!.ref
    session.setDraft(id, () => ({ ...current, references: [reference(current.text)] }))
    const { RpcError: LiveRpcError } = await import('@antumi/protocol')
    const rejected = new LiveRpcError('session was gone', -32000, 'session-not-found')
    firstReply.reject(rejected)
    await vi.waitFor(() => expect(session.useSession.getState().deliveries[id]?.[0]).toMatchObject({
      ...original, ref, references: [reference(original.text)], phase: 'failed', uncertain: false
    }))
    session.restoreDelivery(id, ref)
    expect(session.useSession.getState().notice).toMatch(/Remove some images|移除部分图片/)
    expect(session.useSession.getState().drafts[id]).toEqual({ ...current, references: [reference(current.text)] })
    expect(session.useSession.getState().deliveries[id]).toHaveLength(1)
    expect(sends).toBe(1)
    session.setDraft(id, (draft) => ({ ...draft, images: draft.images.slice(1) }))
    session.restoreDelivery(id, ref)
    session.restoreDelivery(id, ref)
    const refs = [reference(current.text), { ...reference(original.text), start: 7, end: 13 }]
    expect(session.useSession.getState().drafts[id]).toEqual({ text: 'new.ts\nold.ts', images: [...current.images.slice(1), ...original.images], references: refs })
    expect(session.useSession.getState().deliveries[id]).toEqual([])
    expect(sends).toBe(1)
    session.setDraftText(id, 'read new.ts\nold.ts')
    session.submitDraft(id)
    await vi.waitFor(() => expect(sends).toBe(2))
    expect(phone.call).toHaveBeenLastCalledWith('conversations.send', expect.objectContaining({
      text: 'read new.ts\nold.ts', images: [...current.images.slice(1), ...original.images].map(({ id }) => id),
      references: refs.map(({ start, end, target }) => ({ start: start + 5, end: end + 5, target }))
    }))
  } finally {
    await session.disconnect()
  }
})

describe('task actions from the Android session', () => {
  it.each([false, true])('does not retry through a legacy task path (safe feature=%s)', async (supported) => {
    const phone = link()
    phone.connection.welcome.access = 'operate'
    if (supported) phone.connection.welcome.features.push('task-turn-retry')
    const id = '21d98f36-e912-44ca-b990-bbac0f48895b'
    const conversation: Conversation = { id, taskId: 'task', title: 'Task', titleLocked: true, agent: 'codex', workspacePath: '/work', projectPaths: [], managedWorkspace: false, sessionId: null, createdAt: 0, updatedAt: 0 }
    await session.boot()
    session.useSession.setState({ computers: [{ ...computer, access: 'operate' }] })
    transport.mockResolvedValue(phone.connection)
    try {
      await session.connect(computer.key)
      session.useSession.setState({ conversations: { [id]: conversation } })
      await session.retryTurn(id, 'stage', 'item')
      const calls = phone.call.mock.calls.filter(([method]) => method === 'conversations.retryTurn')
      expect(calls).toHaveLength(supported ? 1 : 0)
    } finally {
      await session.disconnect()
    }
  })
})

describe('phone link ownership', () => {
  it.each(['active', 'background', null])('restores saved background connection from boot when AppState is %s', async (initial) => {
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection: true, conversationAlerts: false })
    app.currentState = initial
    const live = link()
    transport.mockResolvedValueOnce(live.connection)
    await session.boot()
    if (initial !== 'active') {
      expect(native.start).not.toHaveBeenCalled()
      expect(transport).not.toHaveBeenCalled()
      foreground('active')
    }
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
    expect(native.start).toHaveBeenCalledOnce()
    const owner = native.start.mock.calls[0]![0]
    native.event({ type: 'started', owner })
    foreground('background')
    expect(live.close).not.toHaveBeenCalled()
    expect(transport).toHaveBeenCalledOnce()
    await session.disconnect()
  })

  it.each(['active', 'background'])('starts the saved preference after first pairing from %s', async (appState) => {
    const { push } = await import('./navigation')
    await session.boot()
    await session.setBackgroundConnection(true)
    expect(native.start).not.toHaveBeenCalled()
    const pending = deferred<MobileConnection>()
    transport.mockReturnValueOnce(pending.promise)
    const route = { name: 'pair' } as const
    push(route)
    const pairing = session.pair(pairingCode, () => {}, route)
    if (appState === 'background') foreground('background')
    const paired = link()
    pending.resolve(paired.connection)
    expect(await pairing).toBeNull()
    if (appState === 'background') {
      expect(native.start).not.toHaveBeenCalled()
      expect(paired.close).toHaveBeenCalledOnce()
      transport.mockResolvedValueOnce(link().connection)
      foreground('active')
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
    }
    expect(native.start).toHaveBeenCalledOnce()
    expect(transport).toHaveBeenCalledTimes(appState === 'active' ? 1 : 2)
    await session.disconnect()
  })

  it.each(['back', 'leave'])('keeps A when the pairing page is dismissed by %s and B approves late', async (way) => {
    const { pop, push, reset, useNavigation } = await import('./navigation')
    const live = link()
    transport.mockResolvedValueOnce(live.connection)
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    await session.boot()
    await vi.waitFor(() => expect(session.useSession.getState().status).toBe('online'))
    reset({ name: 'conversations' })
    await session.setBackgroundConnection(true)
    const owner = native.start.mock.calls[0]![0]
    native.event({ type: 'started', owner })

    const pending = deferred<MobileConnection>()
    transport.mockReturnValueOnce(pending.promise)
    const route = { name: 'pair' } as const
    push(route)
    const code = vi.fn()
    const first = session.pair(otherCode, code, route)
    const options = transport.mock.calls[1]![0]
    options.onPairingCode?.('123456')
    expect(code).toHaveBeenCalledWith('123456')
    expect(live.close).not.toHaveBeenCalled()
    expect(native.stop).not.toHaveBeenCalled()
    if (way === 'back') pop()
    else reset({ name: 'computers' })
    expect(options.signal?.aborted).toBe(true)
    options.onPairingCode?.('654321')
    expect(code).toHaveBeenCalledOnce()

    const next = deferred<MobileConnection>()
    transport.mockReturnValueOnce(next.promise)
    const nextRoute = { name: 'pair' } as const
    push(nextRoute)
    const unmount = new AbortController()
    const second = session.pair(otherCode, () => {}, nextRoute, unmount.signal)
    const late = link()
    pending.resolve(late.connection)
    expect(await first).not.toBeNull()
    expect(late.close).toHaveBeenCalledOnce()
    expect(useNavigation.getState().stack.at(-1)).toBe(nextRoute)
    expect(session.useSession.getState().computers.map((entry) => entry.key)).toEqual([computer.key])
    expect(session.useSession.getState()).toMatchObject({ current: computer.key, status: 'online', backgroundState: 'running' })
    expect(native.stop).not.toHaveBeenCalled()

    const approved = link()
    next.resolve(approved.connection)
    expect(await second).toBeNull()
    unmount.abort()
    expect(approved.close).not.toHaveBeenCalled()
    expect(live.close).toHaveBeenCalledOnce()
    expect(native.stop).toHaveBeenCalledExactlyOnceWith(owner)
    expect(native.start).toHaveBeenCalledTimes(2)
    expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
    expect(session.useSession.getState().computers.map((entry) => entry.key)).toEqual([otherKey, computer.key])
    await session.disconnect()
  })

  it('cancels a handshake and ignores later foreground events after manual disconnect', async () => {
    const { boot, connect, disconnect, useSession } = session
    await boot()
    useSession.setState({ computers: [computer] })
    const pending = deferred<MobileConnection>()
    transport.mockReturnValueOnce(pending.promise)
    const connecting = connect(computer.key)
    await vi.waitFor(() => expect(useSession.getState().status).toBe('connecting'))
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
    await disconnect()
    expect(transport.mock.calls[0]![0].signal?.aborted).toBe(true)
    const late = link()
    pending.resolve(late.connection)
    await connecting
    foreground('background')
    foreground('active')
    expect(late.close).toHaveBeenCalledOnce()
    expect(transport).toHaveBeenCalledTimes(1)
    expect(useSession.getState().status).toBe('disconnected')
  })

  it('reconnects on network recovery in the background and stops after disabling it', async () => {
    const { boot, connect, disconnect, setBackgroundConnection, useSession } = session
    await boot()
    useSession.setState({ computers: [computer] })
    transport.mockClear()
    const live = link()
    transport.mockResolvedValueOnce(live.connection)
    await connect(computer.key)
    await setBackgroundConnection(true)
    const events = native.event
    const owner = native.start.mock.calls.at(-1)![0]
    events({ type: 'started', owner })
    foreground('background')
    expect(live.close).not.toHaveBeenCalled()
    live.ended.resolve('lost')
    await vi.waitFor(() => expect(useSession.getState().status).toBe('offline'))
    const recovered = link()
    transport.mockResolvedValueOnce(recovered.connection)
    events({ type: 'network', owner })
    await vi.waitFor(() => expect(useSession.getState().status).toBe('online'))
    await setBackgroundConnection(false)
    expect(recovered.close).toHaveBeenCalledOnce()
    expect(native.stop).toHaveBeenCalled()
    events({ type: 'network', owner })
    expect(transport).toHaveBeenCalledTimes(2)
    expect(useSession.getState().status).toBe('offline')
    await disconnect()
  })

  it('routes cold and warm notification taps and tells of live changes by the shared rule', async () => {
    const { reset, useNavigation } = await import('./navigation')
    const { boot, setBackgroundConnection, setConversationAlerts, startNotificationRouting, unlock, useSession } = session
    await boot()
    useSession.setState({ computers: [computer] })
    const approval = { requestId: 'old', kind: 'approval' as const, tool: null, title: 'tool', decisions: [], open: 1 }
    const conversation: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: '', titleLocked: false, agent: 'claude', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
      chat: { turn: 'awaiting', request: approval }
    }
    const target = { computer: computer.key, pairedAt: computer.pairedAt, conversation: conversation.id }
    const { connection, ended } = link()
    const call = vi.fn((method: string) => method === 'conversations.get' ? conversation : method === 'conversations.list' ? [conversation] : [])
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: call(method) }))
    })
    const changed = (value: Conversation) => rpc.receive(JSON.stringify({
      jsonrpc: '2.0', method: 'conversations.changed', params: { conversation: value }
    }))
    transport.mockResolvedValueOnce({ ...connection, ...rpc })
    reset({ name: 'conversations' })
    await setConversationAlerts(true)
    useSession.setState({ current: computer.key, status: 'offline', locked: true })
    notices.take.mockResolvedValueOnce(target)
    const stopRouting = startNotificationRouting()
    try {
      foreground('active')
      await vi.waitFor(() => expect(useSession.getState().status).toBe('online'))
      await setBackgroundConnection(true)
      const initialOwner = native.start.mock.calls.at(-1)![0]
      native.event({ owner: initialOwner, type: 'started' })
      foreground('background')
      expect(useSession.getState().backgroundState).toBe('running')
      changed(conversation)
      expect(notices.show).not.toHaveBeenCalled()
      const question = { ...conversation, chat: { turn: 'idle' as const, request: { ...approval, requestId: 'ask', kind: 'question' as const, async: true } } }
      changed(question)
      changed(question)
      changed({ ...conversation, chat: { turn: 'awaiting', request: { ...approval, requestId: 'new' } } })
      changed({ ...conversation, chat: { turn: 'idle' } })
      changed({ ...conversation, chat: { turn: 'idle' } })
      expect(notices.show.mock.calls).toEqual([[target, 'finishedAsking', ''], [target, 'waiting', ''], [target, 'finished', '']])
      expect(call).not.toHaveBeenCalledWith('conversations.get')
      foreground('active')
      unlock()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: conversation.id }))

      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce(target)
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: conversation.id }))

      await setConversationAlerts(false)
      changed({ ...conversation, chat: { turn: 'awaiting', request: { ...approval, requestId: 'disabled' } } })
      expect(notices.show).toHaveBeenCalledTimes(3)
      expect(notices.clear).toHaveBeenCalledWith(undefined, undefined)
      expect(useSession.getState().status).toBe('online')
      await setConversationAlerts(true)
      await setBackgroundConnection(true)
      const owner = native.start.mock.calls.at(-1)![0]
      native.event({ owner, type: 'started' })
      ended.resolve('revoked')
      await vi.waitFor(() => expect(useSession.getState().status).toBe('revoked'))
      expect(notices.clear).toHaveBeenLastCalledWith(computer.key, undefined)
      expect(native.stop).toHaveBeenLastCalledWith(owner)
    } finally {
      stopRouting()
    }
  })

  it('tells of live changes only after the list and outside the conversation on screen', async () => {
    const push = await import('./push')
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    await session.setConversationAlerts(true)
    const build: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: 'Fix the build', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
      chat: { turn: 'awaiting', request: { requestId: 'offline', kind: 'approval', tool: null, title: 'tool', decisions: [], open: 1 } }
    }
    const docs: Conversation = { ...build, id: '19e0a16e-0da5-493a-98fb-2ac779bf0a04', title: 'Write docs', chat: { turn: 'running' } }
    const list = deferred<void>()
    let listId: number | undefined
    const reply = (id: number, result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      if (method === 'conversations.list') { listId = id; list.resolve() }
      else reply(id, [])
    })
    const changed = (conversation: Conversation, turn: 'idle' | 'running' | 'awaiting') => rpc.receive(JSON.stringify({
      jsonrpc: '2.0', method: 'conversations.changed',
      params: { conversation: { ...conversation, chat: turn === 'awaiting' ? build.chat : { turn } } }
    }))
    transport.mockResolvedValueOnce({ ...link().connection, ...rpc })
    const connecting = session.connect(computer.key)
    await list.promise
    // Before the list there is nothing live to compare with; the frame still wins over the list.
    changed(docs, 'idle')
    reply(listId!, [build, docs])
    await connecting
    expect(session.useSession.getState().conversations[docs.id]?.chat?.turn).toBe('idle')
    changed(docs, 'idle')
    changed(build, 'running')
    changed(build, 'idle')

    changed(docs, 'running')
    changed(docs, 'awaiting')
    push.showingConversation(docs.id)
    changed(docs, 'running')
    changed(docs, 'idle')
    push.showingConversation(null)
    changed(docs, 'awaiting')
    expect(notices.show.mock.calls.map(([target, alert, title]) => [target.conversation, alert, title]))
      .toEqual([[build.id, 'finished', 'Fix the build'], [docs.id, 'waiting', 'Write docs'], [docs.id, 'waiting', 'Write docs']])
    await session.disconnect()
  })

  it.each(['cold start', 'computer switch'])('leaves alerts to push only once the computer accepts the subscription after %s', async (entry) => {
    const subscription = { endpoint: 'https://push.invalid/test', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) }
    pushNative.distributor.mockReturnValue('test-distributor')
    pushNative.registration.mockReturnValue(subscription)
    vi.resetModules()
    app.listeners.clear()
    session = await import('./session')
    const { usePush } = await import('./push')
    await session.boot()
    const other = { ...computer, key: otherKey }
    session.useSession.setState({ computers: [computer, other] })
    await session.setConversationAlerts(true)

    const running: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: 'Codex reply', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
      chat: { turn: 'running' }, lastTurn: null
    }
    function pushLink() {
      const pending: number[] = []
      const { connection } = link()
      connection.welcome.serverVersion = '0.22.2'
      connection.welcome.features.push('mobile-push')
      const rpc = createRpcClient((frame) => {
        const { id, method } = JSON.parse(frame)
        if (method === 'mobile.setPush') pending.push(id)
        else rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'conversations.list' ? [running] : [] }))
      })
      function pushReply(accepted: boolean) {
        const id = pending.shift()
        expect(id).toBeDefined()
        rpc.receive(JSON.stringify(accepted
          ? { jsonrpc: '2.0', id, result: { ok: true } }
          : { jsonrpc: '2.0', id, error: { code: -32603, message: 'registration refused' } }))
      }
      const finish = (id: string) => rpc.receive(JSON.stringify({
        jsonrpc: '2.0', method: 'conversations.changed',
        params: { conversation: { ...running, chat: { turn: 'idle' }, lastTurn: { stageId: 'stage', id, state: 'completed' } } }
      }))
      return { connection: { ...connection, ...rpc }, finish, pending, pushReply }
    }

    try {
      if (entry === 'computer switch') {
        const first = pushLink()
        transport.mockResolvedValueOnce(first.connection)
        await session.connect(computer.key)
        first.pushReply(true)
        await vi.waitFor(() => expect(usePush.getState().state.kind).toBe('on'))
      }

      const next = pushLink()
      transport.mockResolvedValueOnce(next.connection)
      await session.connect(other.key)
      expect(next.pending).toHaveLength(1)
      expect(session.useSession.getState().conversations[running.id]?.chat?.turn).toBe('running')
      // Until this computer accepts the subscription, the phone tells of the turn itself.
      next.finish('pending')
      next.finish('pending')
      expect(notices.show).toHaveBeenCalledTimes(1)

      next.pushReply(false)
      await vi.waitFor(() => expect(usePush.getState().state.kind).toBe('failed'))
      next.finish('rejected')
      expect(notices.show).toHaveBeenCalledTimes(2)

      const retry = session.pushTurnedOn()
      next.pushReply(true)
      await retry
      expect(usePush.getState().state).toEqual({ kind: 'on', computerKey: other.key })
      next.finish('accepted')
      expect(notices.show).toHaveBeenCalledTimes(2)

      pushNative.registration.mockReturnValue(null)
      pushNative.changed({ instance: other.key })
      next.finish('unregister-pending')
      expect(notices.show).toHaveBeenCalledTimes(3)
      next.pushReply(false)
      next.finish('unregister-rejected')
      expect(notices.show).toHaveBeenCalledTimes(4)
      pushNative.changed({ instance: other.key })
      next.pushReply(true)
      await new Promise((resolve) => setTimeout(resolve, 0))
      next.finish('unregister-confirmed')
      next.finish('unregister-confirmed')
      const target = { computer: other.key, pairedAt: other.pairedAt, conversation: running.id }
      expect(notices.show).toHaveBeenCalledTimes(5)
      expect(notices.show).toHaveBeenLastCalledWith(target, 'finished', running.title)

      pushNative.registration.mockReturnValue(subscription)
      pushNative.changed({ instance: other.key })
      next.finish('replacement-pending')
      expect(notices.show).toHaveBeenCalledTimes(6)
      next.pushReply(true)
      await vi.waitFor(() => expect(usePush.getState().state.kind).toBe('on'))
      next.finish('replacement-accepted')
      expect(notices.show).toHaveBeenCalledTimes(6)
    } finally {
      await session.disconnect()
    }
  })


  it.each([
    { server: true, nativeVersion: 2, expected: 2 },
    { server: false, nativeVersion: 2, expected: undefined },
    { server: true, nativeVersion: undefined, expected: undefined }
  ])('registers native failure and review support only when supported by both sides ($server, $nativeVersion)', async ({ server, nativeVersion, expected }) => {
    const endpoint = { endpoint: 'https://push.invalid/a', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) }
    pushNative.distributor.mockReturnValue('test-distributor')
    pushNative.registration.mockReturnValue(endpoint)
    pushNative.failurePayloadVersion.mockReturnValueOnce(nativeVersion)
    pushNative.supportsTaskReview.mockReturnValueOnce(nativeVersion === 2)
    const { connection } = link()
    connection.welcome.features.push('mobile-push')
    if (server) connection.welcome.features.push('mobile-push-failure-v2', 'mobile-push-task-review')
    const sent = vi.fn()
    const rpc = createRpcClient((frame) => {
      const { id, method, params } = JSON.parse(frame)
      sent(method, params)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }))
    })
    const { syncPush } = await import('./push')
    await syncPush({ ...connection, ...rpc }, computer, true, () => true)
    expect(sent).toHaveBeenCalledExactlyOnceWith('mobile.setPush', {
      subscription: expected === undefined ? endpoint : { ...endpoint, failurePayloadVersion: expected, taskReviewPairedAt: computer.pairedAt }
    })
  })

  it.each(['turned off', 'unregistered', 'failed', 'replacement', 'out of order', 're-paired'])('discards an obsolete push reply after %s', async (change) => {
    const first = { endpoint: 'https://push.invalid/a', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) }
    const second = { ...first, endpoint: 'https://push.invalid/b' }
    pushNative.distributor.mockReturnValue('test-distributor')
    pushNative.registration.mockReturnValue(first)
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    const { usePush } = await import('./push')
    const pending: { id: number; subscription: unknown; receive: (frame: string) => void }[] = []
    function pushLink() {
      const { connection } = link()
      connection.welcome.features.push('mobile-push')
      const rpc = createRpcClient((frame) => {
        const { id, method, params } = JSON.parse(frame)
        if (method === 'mobile.setPush') pending.push({ id, subscription: params.subscription, receive: rpc.receive })
        else rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'mobile.pushKey' ? { key: computer.key } : [] }))
      })
      return { ...connection, ...rpc }
    }
    function reply(index: number, accepted = true) {
      const { id, receive } = pending[index]!
      receive(JSON.stringify(accepted ? { jsonrpc: '2.0', id, result: { ok: true } }
        : { jsonrpc: '2.0', id, error: { code: -32603, message: 'registration refused' } }))
    }
    const { push } = await import('./navigation')
    transport.mockResolvedValueOnce(pushLink())
    try {
      await session.connect(computer.key)
      expect(pending[0]?.subscription).toEqual(first)
      const expected = change === 'turned off' ? 'off' : change === 'failed' || change === 'out of order' ? 'failed' : 'pending'
      switch (change) {
        case 'turned off': {
          const stopping = session.pushTurnedOff()
          expect(pending[1]?.subscription).toBeNull()
          reply(1)
          await stopping
          break
        }
        case 'unregistered':
          pushNative.registration.mockReturnValue(null)
          pushNative.changed({ instance: computer.key })
          break
        case 'failed':
          pushNative.registration.mockReturnValue({ failed: 'ACTION_REQUIRED' })
          pushNative.changed({ instance: computer.key })
          break
        case 'replacement':
        case 'out of order':
          pushNative.registration.mockReturnValue(second)
          pushNative.changed({ instance: computer.key })
          expect(pending[1]?.subscription).toEqual(second)
          if (change === 'out of order') reply(1, false)
          break
        case 're-paired': {
          pushNative.registration.mockReturnValue(second)
          transport.mockResolvedValueOnce(pushLink())
          const route = { name: 'pair' } as const
          push(route)
          expect(await session.pair(pairingCode, () => {}, route)).toBeNull()
          expect(pending[1]?.subscription).toEqual(second)
          expect(session.useSession.getState().computers.find((entry) => entry.key === computer.key)?.pairedAt).not.toBe(computer.pairedAt)
          break
        }
      }
      reply(0)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(usePush.getState().state.kind).toBe(expected)
      if (change === 'unregistered') {
        expect(pending[1]?.subscription).toBeNull()
        reply(1)
      }
      if (change === 'replacement' || change === 're-paired') {
        reply(1)
        await vi.waitFor(() => expect(usePush.getState().state).toEqual({ kind: 'on', computerKey: computer.key }))
      }
    } finally {
      await session.disconnect()
    }
  })

  it.each(['first connection', 'reconnect', 'task change', 'task list rejection', 'task change then disconnect', 'ownership in frame before disconnect', 'disconnect before ownership', 'legacy reassignment'])('keeps both observed rounds until task ownership is known after %s', async (entry) => {
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    await session.setConversationAlerts(true)
    const ordinaryTask = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const teamTask = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const running: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: 'Ordinary', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0, taskId: ordinaryTask,
      chat: { turn: 'running' }, lastTurn: null
    }
    const team: Conversation = { ...running, id: '19e0a16e-0da5-493a-98fb-2ac779bf0a04', taskId: teamTask, title: 'Coordination' }
    const row = { title: '', details: '', status: 'pending', repos: [], dependsOn: [], agent: 'codex', createdAt: 0, updatedAt: 0 }
    const teamRow = { ...row, id: teamTask, squadId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }
    const taskRows = [{ ...row, id: ordinaryTask, status: 'running', squadId: null }, teamRow]
    if (entry === 'reconnect') {
      const first = link()
      first.call.mockImplementation(async (method?: string) => method === 'tasks.list' ? [{ id: teamTask }] : [])
      transport.mockResolvedValueOnce(first.connection)
      await session.connect(computer.key)
      first.ended.resolve('lost')
      await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
    }
    const tasksRequested = deferred<number>()
    const { connection, ended } = link()
    const result = (id: number, value: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: value }))
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      if (method === 'tasks.list') tasksRequested.resolve(id)
      else result(id, method === 'conversations.list' ? [running, team] : [])
    })
    const finish = (conversation: Conversation, turn = 'turn', ordinaryTask?: boolean) => rpc.receive(JSON.stringify({
      jsonrpc: '2.0', method: 'conversations.changed',
      params: { ordinaryTask, conversation: { ...conversation, chat: { turn: 'idle' }, lastTurn: { stageId: 'stage', id: turn, state: 'completed' } } }
    }))
    transport.mockResolvedValueOnce({ ...connection, ...rpc })
    try {
      const connecting = session.connect(computer.key)
      const taskListId = await tasksRequested.promise
      finish(team)
      finish(running)
      finish(running, 'second-turn')
      finish(running, 'second-turn')
      expect(notices.show).not.toHaveBeenCalled()
      if (entry.endsWith('before disconnect') || entry === 'disconnect before ownership') {
        if (entry === 'ownership in frame before disconnect') {
          finish(team, 'known-team', false)
          finish(running, 'known-ordinary', true)
        }
        ended.resolve('lost')
        await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
        result(taskListId, taskRows)
        await connecting
        const next = link()
        next.call.mockImplementation(async (method) => method === 'tasks.list' ? taskRows : [])
        transport.mockResolvedValueOnce(next.connection)
        await session.connect(computer.key)
        expect(notices.show).toHaveBeenCalledTimes(entry === 'ownership in frame before disconnect' ? 1 : 0)
        return
      }
      const changeTask = (task: { id: string; status: string; squadId: string | null }) => rpc.receive(JSON.stringify({
        jsonrpc: '2.0', method: 'tasks.changed', params: { task }
      }))
      if (entry === 'legacy reassignment') {
        changeTask({ ...teamRow, squadId: null })
        expect(notices.show).not.toHaveBeenCalled()
        result(taskListId, taskRows)
        await connecting
        expect(notices.show).toHaveBeenCalledTimes(2)
        return
      }
      if (entry === 'task list rejection') {
        rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: taskListId, error: { code: -32603, message: 'list rejected' } }))
        await connecting
      }
      if (entry.startsWith('task')) {
        changeTask(teamRow)
        changeTask(taskRows[0]!)
        expect(notices.show).toHaveBeenCalledTimes(2)
        finish(running, 'third-turn')
        expect(notices.show).toHaveBeenCalledTimes(3)
        if (entry === 'task change then disconnect') {
          ended.resolve('lost')
          await vi.waitFor(() => expect(session.useSession.getState().status).toBe('offline'))
          result(taskListId, taskRows)
          await connecting
          expect(notices.show).toHaveBeenCalledTimes(3)
        } else if (entry !== 'task list rejection') {
          result(taskListId, [])
          await connecting
          finish(running, 'fourth-turn')
          expect(notices.show).toHaveBeenCalledTimes(4)
        }
      } else {
        result(taskListId, taskRows)
        await connecting
        expect(notices.show).toHaveBeenCalledTimes(2)
      }
      for (const call of notices.show.mock.calls) expect(call).toEqual([
        { computer: computer.key, pairedAt: computer.pairedAt, conversation: running.id }, 'finished', running.title
      ])
    } finally {
      await session.disconnect()
    }
  })

  it.each(['replies', 'times out'])('closes only the forgotten link when push unregister %s during a pending save', async (outcome) => {
    const { reset, useNavigation } = await import('./navigation')
    const other = { ...computer, key: otherKey, name: 'Other' }
    const chat: Conversation = {
      id: '21d98f36-e912-44ca-b990-bbac0f48895b', title: '', titleLocked: false, agent: 'claude', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0
    }
    const target = { computer: computer.key, pairedAt: computer.pairedAt, conversation: chat.id }
    const staleTap = deferred<NotificationTarget>()
    const unregister = deferred<unknown>()
    const saved = deferred<void>()
    const forgetSettled = vi.fn()
    const pushKey = deferred<{ key: string }>()
    const oldLookup = deferred<Conversation>()
    const methods = vi.fn()
    const makeLink = (supportsPush: boolean) => {
      const live = link()
      if (supportsPush) live.connection.welcome.features.push('mobile-push')
      const rpc = createRpcClient(async (frame) => {
        const { id, method, params } = JSON.parse(frame)
        methods(method, params)
        const result = method === 'mobile.setPush' ? await unregister.promise
          : method === 'mobile.pushKey' ? await pushKey.promise
            : method === 'conversations.get' ? (supportsPush ? await oldLookup.promise : chat)
              : method === 'conversations.list' ? [{ ...chat, chat: { turn: 'running' } }] : []
        rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })
      const finished = () => rpc.receive(JSON.stringify({
        jsonrpc: '2.0', method: 'conversations.changed', params: { conversation: { ...chat, chat: { turn: 'idle' } } }
      }))
      return { connection: { ...live.connection, ...rpc }, close: live.close, finished }
    }
    const oldLink = makeLink(true)
    const otherLink = makeLink(false)
    pushNative.distributor.mockReturnValue('test-distributor')
    transport.mockResolvedValueOnce(oldLink.connection).mockResolvedValueOnce(otherLink.connection)
    vi.mocked(loadComputers).mockResolvedValueOnce([computer, other])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection: false, conversationAlerts: true })
    await session.boot()
    reset({ name: 'conversations' })
    const stopRouting = session.startNotificationRouting()
    try {
      await vi.waitFor(() => expect(methods).toHaveBeenCalledWith('mobile.pushKey', {}))
      notices.take.mockResolvedValueOnce(target)
      notices.tap()
      await vi.waitFor(() => expect(methods).toHaveBeenCalledWith('conversations.get', { id: chat.id }))
      methods.mockClear()
      notices.take.mockReturnValueOnce(staleTap.promise)
      notices.tap()
      vi.mocked(saveComputers).mockImplementationOnce(() => saved.promise)
      const forgetting = session.forget(computer.key)
      void forgetting.then(forgetSettled, forgetSettled)
      expect(methods).toHaveBeenCalledWith('mobile.setPush', { subscription: null })
      expect(oldLink.close).not.toHaveBeenCalled()
      expect(pushNative.unregister).toHaveBeenCalledExactlyOnceWith(computer.key)
      expect(notices.clear).toHaveBeenCalledWith(computer.key, undefined)
      oldLink.finished()
      expect(notices.show).not.toHaveBeenCalled()
      expect(session.openComputer(computer.key)).toBe(false)
      notices.take.mockResolvedValueOnce(target)
      notices.tap()
      await Promise.resolve()
      expect(methods).not.toHaveBeenCalledWith('conversations.get', { id: chat.id })

      await session.connect(otherKey)
      expect(saveComputers).toHaveBeenLastCalledWith([other])
      pushKey.resolve({ key: 'late-key' })
      otherLink.finished()
      const otherTarget = { ...target, computer: otherKey }
      expect(notices.show).toHaveBeenCalledExactlyOnceWith(otherTarget, 'finished', '')
      notices.take.mockResolvedValueOnce(otherTarget)
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: chat.id }))
      reset({ name: 'conversations' })
      oldLookup.resolve(chat)
      if (outcome === 'replies') unregister.resolve({ ok: true })
      else {
        const deadline = native.later.mock.calls.find(([, delay]) => delay === 10_000)
        expect(deadline).toBeDefined()
        deadline?.[0]()
      }
      await vi.waitFor(() => expect(oldLink.close).toHaveBeenCalledOnce())
      expect(otherLink.close).not.toHaveBeenCalled()
      expect(forgetSettled).not.toHaveBeenCalled()
      saved.resolve()
      await forgetting
      staleTap.resolve(target)
      await Promise.resolve()
      expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
      expect(session.useSession.getState()).toMatchObject({ current: otherKey, status: 'online', computers: [{ key: otherKey }] })
      expect(otherLink.close).not.toHaveBeenCalled()
      expect(pushNative.register).not.toHaveBeenCalled()
      expect(oldLink.close).toHaveBeenCalledOnce()
    } finally {
      saved.resolve()
      unregister.resolve({ ok: true })
      pushKey.resolve({ key: 'late-key' })
      oldLookup.resolve(chat)
      staleTap.resolve(target)
      stopRouting()
      await session.disconnect()
    }
  })

  it('does not notify for review snapshots and opens a delivered task only after unlock', async () => {
    const { reset, useNavigation } = await import('./navigation')
    const id = '19e0a16e-0da5-493a-98fb-2ac779bf0a04'
    const task = { id, title: 'Delivered', details: '', status: 'review', repos: [], dependsOn: [], agent: 'codex', createdAt: 0, updatedAt: 0 }
    const request = vi.fn()
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      request(method)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'tasks.list' ? [task] : [] }))
    })
    const event = (method: string, params: object) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', method, params }))
    const delivery = { id: '21d98f36-e912-44ca-b990-bbac0f48895b', taskId: id }
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: true, backgroundConnection: false, conversationAlerts: true })
    transport.mockResolvedValueOnce({ ...link().connection, ...rpc })
    const stopRouting = session.startNotificationRouting()
    try {
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().tasks[id]?.status).toBe('review'))
      expect(notices.showTaskReview).not.toHaveBeenCalled()
      event('tasks.changed', { task })
      expect(notices.showTaskReview).not.toHaveBeenCalled()
      event('tasks.reviewReady', delivery)
      expect(notices.showTaskReview).toHaveBeenCalledExactlyOnceWith({ computer: computer.key, pairedAt: computer.pairedAt, task: id, pushed: false }, delivery.id)
      const lookupCount = request.mock.calls.filter(([method]) => method === 'tasks.list').length
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: 0, task: id, pushed: false })
      notices.tap()
      expect(useNavigation.getState().stack.at(-1)?.name).toBe('conversations')
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: computer.pairedAt, task: id, pushed: false })
      notices.tap()
      await Promise.resolve()
      expect(request.mock.calls.filter(([method]) => method === 'tasks.list')).toHaveLength(lookupCount)
      session.unlock()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'task', id }))
      expect(session.useSession.getState().welcome?.access).toBe('view')

      await session.setConversationAlerts(false)
      pushNative.distributor.mockReturnValue('ntfy')
      pushNative.registration.mockReturnValue({ endpoint: 'https://example.invalid/up', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) })
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: computer.pairedAt, task: id, pushed: true })
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'task', id }))
      event('tasks.changed', { task: { ...task, status: 'done' } })
      expect(notices.showTaskReview).toHaveBeenCalledOnce()
    } finally {
      stopRouting()
      await session.disconnect()
    }
  })

  it.each(['unregistered before tap', 'failed before tap', 'failed before unlock', 'turned off before unlock', 'forgotten before unlock', 'old pairing', 'task unavailable'] as const)(
    'routes a delivered review according to current pairing and access when %s', async (change) => {
      const { reset, useNavigation } = await import('./navigation')
      const { usePush } = await import('./push')
      const id = '19e0a16e-0da5-493a-98fb-2ac779bf0a04'
      const task = { id, title: 'Delivered', details: '', status: 'review', repos: [], dependsOn: [], agent: 'codex', createdAt: 0, updatedAt: 0 }
      const target = { computer: computer.key, pairedAt: computer.pairedAt, task: id, pushed: true }
      const delivery = { id: '21d98f36-e912-44ca-b990-bbac0f48895b', taskId: id }
      const lookups: string[] = []
      let available = true
      const rpc = createRpcClient((frame) => {
        const { id, method } = JSON.parse(frame)
        lookups.push(method)
        const result = method === 'tasks.list' && available ? [task] : method === 'mobile.setPush' ? { ok: true } : []
        rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })
      vi.mocked(loadComputers).mockResolvedValueOnce([computer])
      vi.mocked(loadSettings).mockResolvedValueOnce({ lock: true, backgroundConnection: false, conversationAlerts: true })
      pushNative.distributor.mockReturnValue('ntfy')
      pushNative.registration.mockReturnValue({ endpoint: 'https://example.invalid/up', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) })
      const live = { ...link().connection, ...rpc }
      live.welcome.features.push('mobile-push')
      transport.mockResolvedValueOnce(live)
      await session.boot()
      await vi.waitFor(() => expect(session.useSession.getState().tasks[id]?.status).toBe('review'))
      expect(usePush.getState().state.kind).toBe('on')
      // The native test covers this local display attempt being deduplicated after push.
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'tasks.reviewReady', params: delivery }))
      expect(notices.showTaskReview).toHaveBeenCalledExactlyOnceWith({ ...target, pushed: false }, delivery.id)

      const failed = { failed: 'ACTION_REQUIRED' }
      if (change === 'unregistered before tap' || change === 'failed before tap') {
        pushNative.registration.mockReturnValue(change === 'unregistered before tap' ? null : failed)
        pushNative.changed({ instance: computer.key })
        expect(usePush.getState().state.kind).not.toBe('on')
      }
      if (change === 'task unavailable') available = false
      const taskLookups = () => lookups.filter((method) => method === 'tasks.list').length
      const before = taskLookups()
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce(change === 'old pairing' ? { ...target, pairedAt: 0 } : target)
      const stopRouting = session.startNotificationRouting()
      try {
        await Promise.resolve()
        expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
        expect(taskLookups()).toBe(before)
        if (change === 'failed before unlock') {
          pushNative.registration.mockReturnValue(failed)
          pushNative.changed({ instance: computer.key })
          expect(usePush.getState().state.kind).toBe('failed')
        }
        if (change === 'turned off before unlock') {
          pushNative.stop.mockImplementationOnce(() => {
            pushNative.distributor.mockReturnValue(null)
            pushNative.registration.mockReturnValue(null)
          })
          await session.pushTurnedOff()
        }
        if (change === 'forgotten before unlock') await session.forget(computer.key)
        session.unlock()
        if (change === 'old pairing' || change === 'turned off before unlock' || change === 'forgotten before unlock') {
          await Promise.resolve()
          expect(taskLookups()).toBe(before)
          expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
        } else if (change === 'task unavailable') {
          await vi.waitFor(() => expect(taskLookups()).toBe(before + 1))
          expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
        } else {
          await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'task', id }))
          expect(taskLookups()).toBe(before + 1)
          expect(session.useSession.getState().welcome?.access).toBe('view')
          reset({ name: 'conversations' })
          notices.tap()
          await Promise.resolve()
          expect(taskLookups()).toBe(before + 1)
          expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'conversations' })
        }
      } finally {
        stopRouting()
        await session.disconnect()
      }
    }
  )

  it('uses live failure events for the paired leader, including during initial sync or in the background', async () => {
    const { reset, useNavigation } = await import('./navigation')
    const leaderId = '21d98f36-e912-44ca-b990-bbac0f48895b'
    const workId = '19e0a16e-0da5-493a-98fb-2ac779bf0a04'
    const leader: Conversation = {
      id: leaderId, title: 'Leader', titleLocked: false, agent: 'codex', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0,
      chat: { turn: 'idle' }, lastTurn: { stageId: 'stage', id: 'old-turn', state: 'failed' }
    }
    const listing = deferred<void>()
    const requested = vi.fn()
    const rpc = createRpcClient((frame) => {
      const { id, method, params } = JSON.parse(frame)
      requested(method, params)
      const reply = (result: unknown) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result }))
      if (method === 'conversations.list') void listing.promise.then(() => reply([leader]))
      else reply(method === 'conversations.get' ? leader : [])
    })
    const notifyFailure = (id: string, kind: 'member' | 'turn') => rpc.receive(JSON.stringify({
      jsonrpc: '2.0', method: 'conversations.workFailed', params: { id, conversationId: leaderId, kind }
    }))
    const target = { computer: computer.key, pairedAt: computer.pairedAt, conversation: leaderId }
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection: true, conversationAlerts: true })
    transport.mockResolvedValueOnce({ ...link().connection, ...rpc })
    const stopRouting = session.startNotificationRouting()
    try {
      reset({ name: 'conversations' })
      void session.boot()
      await vi.waitFor(() => expect(requested).toHaveBeenCalledWith('conversations.list', expect.anything()))
      await vi.waitFor(() => expect(native.start).toHaveBeenCalled())
      native.event({ type: 'started', owner: native.start.mock.calls.at(-1)![0] })
      foreground('background')
      notifyFailure(workId, 'member')
      expect(notices.showFailure).toHaveBeenCalledExactlyOnceWith(target, { id: workId, conversationId: leaderId, kind: 'member' })
      listing.resolve()
      await vi.waitFor(() => expect(session.useSession.getState().conversations[leaderId]).toBeDefined())
      expect(notices.showFailure).toHaveBeenCalledOnce()
      expect(notices.show).not.toHaveBeenCalled()

      foreground('active')
      notices.take.mockResolvedValueOnce(target)
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'chat', id: leaderId }))
      const { showingConversation } = await import('./push')
      showingConversation(leaderId)
      notifyFailure('a'.repeat(64), 'turn')
      expect(notices.showFailure).toHaveBeenCalledOnce()

      reset({ name: 'conversations' })
      showingConversation(null)
      await session.setConversationAlerts(false)
      notifyFailure('b'.repeat(64), 'turn')
      expect(notices.showFailure).toHaveBeenCalledOnce()
    } finally {
      listing.resolve()
      stopRouting()
      await session.disconnect()
    }
  })

  it.each(['agent', 'provider'] as const)('opens a %s quota change on a view-only phone with conversation alerts off', async (kind) => {
    const { reset, useNavigation } = await import('./navigation')
    const target = kind === 'agent' ? { kind, agent: 'codex', account: 'work' } : { kind, id: 'site' }
    const key = kind === 'agent' ? 'codex/work' : 'provider/site'
    const alert = { id: '21d98f36-e912-44ca-b990-bbac0f48895b', target, subject: 'Work',
      window: kind === 'agent' ? 'weekly' : 'balance', model: null, level: 'low', resetsAt: null }
    const usage = { agent: 'codex', account: 'work', status: 'ok', windows: [{ kind: 'weekly', model: null, usedPercent: 90, windowMinutes: 10080, resetsAt: null }],
      error: null, plan: null, updatedAt: 1 }
    const provider = { id: 'site', name: 'Work', preset: 'custom', models: [{ id: 'm', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      anthropic: null, openai: { responsesUrl: 'https://site.example/v1', chatUrl: null }, defaultModel: 'm', smallModel: 'm', agents: ['codex'],
      hasKey: true, revision: 1, createdAt: 1, updatedAt: 1, newApiThreshold: 100 }
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'modelProviders.list' ? [provider] : method === 'usage.list' ? [usage] : [] }))
    })
    const live = { ...link().connection, ...rpc }
    live.welcome.features.push('quota-alerts')
    pushNative.quotaEnabled.mockReturnValue(true)
    transport.mockResolvedValueOnce(live)
    await session.boot()
    session.useSession.setState({ computers: [computer] })
    await session.connect(computer.key)
    const stop = session.startNotificationRouting()
    try {
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'quota.alert', params: alert }))
      expect(pushNative.showQuota).toHaveBeenCalledExactlyOnceWith(computer.key, computer.pairedAt, key, alert.id, 'Work', expect.any(String), expect.any(String))
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: computer.pairedAt, quota: key, pushed: true })
      notices.tap()
      await vi.waitFor(() => expect(useNavigation.getState().stack.at(-1)).toEqual({ name: 'quota', target: key }))
      pushNative.quotaEnabled.mockReturnValue(false)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', method: 'quota.alert', params: alert }))
      expect(pushNative.showQuota).toHaveBeenCalledTimes(1)
    } finally {
      stop()
      await session.disconnect()
    }
  })

  it('opens ntfy and local notification taps through the App entry point', async () => {
    const { reset, useNavigation } = await import('./navigation')
    const localId = '21d98f36-e912-44ca-b990-bbac0f48895b'
    const coldId = '19e0a16e-0da5-493a-98fb-2ac779bf0a04'
    const warmId = '7504e048-33ca-4672-8c77-75ad298eec6c'
    const chat: Conversation = {
      id: localId, title: '', titleLocked: false, agent: 'claude', workspacePath: '/work',
      projectPaths: [], managedWorkspace: false, sessionId: 'session', createdAt: 0, updatedAt: 0
    }
    const chatLink = (id: string, key = computer.key) => encodeChatLink({ computer: key, conversation: id })
    const removeUrl = vi.fn()
    let openUrl: ((event: { url: string }) => void) | undefined
    const cleanups: (() => void)[] = []
    const mocks = {
      'expo-status-bar': 'StatusBar', 'react-native-safe-area-context': 'SafeAreaProvider',
      'react-native-keyboard-controller': 'KeyboardProvider', 'lucide-react-native': 'Fingerprint',
      './components/quota': 'QuotaScreen', './components/ui': 'Button', './components/apk-update-sheet': 'ApkUpdateSheet', './screens/ChatScreen': 'ChatScreen',
      './screens/ComputersScreen': 'ComputersScreen', './screens/ConversationsScreen': 'ConversationsScreen',
      './screens/DelegationsScreen': 'DelegationsScreen', './screens/HandoffScreen': 'HandoffScreen', './screens/NewConversationScreen': 'NewConversationScreen',
      './screens/PairScreen': 'PairScreen', './screens/SettingsScreen': 'SettingsScreen',
      './screens/NewTaskScreen': 'NewTaskScreen', './screens/TaskScreen': 'TaskScreen', './screens/TasksScreen': 'TasksScreen',
      'expo-local-authentication': 'authenticateAsync', './status-bar': 'restoreStatusBar', './updates': 'checkDaily'
    }
    for (const [path, name] of Object.entries(mocks)) vi.doMock(path, () => ({ [name]: () => null }))
    vi.doMock('./theme', () => ({ useTheme: () => ({}) }))
    vi.doMock('react', () => ({
      useEffect(effect: () => () => void) { cleanups.push(effect()) }
    }))
    vi.doMock('./session', () => ({
      ...session,
      useSession: Object.assign(() => false, { getState: session.useSession.getState })
    }))
    vi.doMock('react-native', () => ({
      AppState: app, BackHandler: { addEventListener: () => ({ remove() {} }) },
      Linking: {
        getInitialURL: async () => chatLink(coldId),
        addEventListener: (_event: string, listener: typeof openUrl) => {
          openUrl = listener
          return { remove: removeUrl }
        }
      },
      StyleSheet: { create: (styles: unknown) => styles }, Text: 'Text', View: 'View'
    }))
    const rpc = createRpcClient((frame) => {
      const { id, method } = JSON.parse(frame)
      rpc.receive(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'conversations.get' ? chat : [] }))
    })
    vi.mocked(loadComputers).mockResolvedValueOnce([computer])
    vi.mocked(loadSettings).mockResolvedValueOnce({ lock: false, backgroundConnection: false, conversationAlerts: true })
    transport.mockResolvedValueOnce({ ...link().connection, ...rpc })
    const currentRoute = () => useNavigation.getState().stack.at(-1)
    try {
      const { App } = await import('./App')
      App()
      await vi.waitFor(() => expect(currentRoute()).toEqual({ name: 'chat', id: coldId }))
      openUrl?.({ url: chatLink(warmId) })
      expect(currentRoute()).toEqual({ name: 'chat', id: warmId })
      openUrl?.({ url: chatLink(coldId, otherKey) })
      expect(currentRoute()).toEqual({ name: 'chat', id: warmId })
      reset({ name: 'conversations' })
      notices.take.mockResolvedValueOnce({ computer: computer.key, pairedAt: computer.pairedAt, conversation: localId })
      notices.tap()
      await vi.waitFor(() => expect(currentRoute()).toEqual({ name: 'chat', id: localId }))
    } finally {
      cleanups.forEach((cleanup) => cleanup())
      for (const path of [...Object.keys(mocks), './theme', 'react', './session', 'react-native']) vi.doUnmock(path)
      await session.disconnect()
    }
    expect(removeUrl).toHaveBeenCalledOnce()
  })
})
