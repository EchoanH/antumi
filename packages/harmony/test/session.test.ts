import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { AgentUsage, ChatItem, Conversation, Environment, ModelProvider, RpcParams, Task, TodoGroup } from '@antumi/protocol'
import type { RpcHandlers } from '../../core/src/rpc-server'
import { Rejection } from '../../core/src/rejection'
import { Session, readCache, type SessionStore } from '../entry/src/main/ets/session/session'
import { conversationWaiting, listed } from '../entry/src/main/ets/model/conversation'
import { latestState, openRequest } from '../entry/src/main/ets/model/chat'
import { percentText, providerServes, resetText, tightestWindow, usedText } from '../entry/src/main/ets/model/usage'
import { canCancel, canMarkDone, startBlocker, startMode } from '../entry/src/main/ets/model/task'
import { openTodoCount } from '../entry/src/main/ets/model/todos'
import { backgroundLabel, backgroundWork, bareCommand, limitAt } from '../entry/src/main/ets/model/background'
import { createHash } from 'node:crypto'
import { until } from '../../core/src/fake-connection'
import { HELLO, dropSockets, nodeSocket, random, startComputer, type TestComputer } from './fixture'
import { STRINGS, useResourceWords } from './words'

// The HarmonyOS app's session, which its pages draw, against the real gateway and core: what the
// user sees after pairing, a chat as it streams, sending and answering, and a link that drops.

const ID = '6a1b9c52-3f0e-4d6a-9b7e-2c8d4e5f6a7b'
const STAGE = '0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f'
// A picture a little over two chunks long, every byte value in it.
const PICTURE = Uint8Array.from({ length: 512 * 1024 * 2 + 1000 }, (_, index) => (index * 7 + 3) % 256)
const PICTURE_ID = `${'ab'.repeat(32)}.png`
const NEW_ID = '7b2c0d63-4f1e-4e7b-8c8f-3d9e5f6a7b8c'
// What the computer has installed: two agents ready, one signed out, one missing, one broken.
const ENVIRONMENT: Environment = {
  checks: [
    { tool: 'git', status: 'ok', version: '2', path: '/usr/bin/git', signedIn: null },
    { tool: 'claude', status: 'ok', version: '2', path: '/bin/claude', signedIn: true },
    { tool: 'codex', status: 'ok', version: '1', path: '/bin/codex', signedIn: null },
    { tool: 'cursor', status: 'ok', version: '1', path: '/bin/cursor', signedIn: false },
    { tool: 'gemini', status: 'missing', version: null, path: null, signedIn: null },
    { tool: 'kimi', status: 'ok', version: '0', path: '/bin/kimi', signedIn: true, problem: 'incompatible-version' }
  ],
  searchPath: [],
  checkedAt: 1
}
const PROVIDER: ModelProvider = {
  id: 'custom-942a7d', name: '自用', preset: 'custom', anthropic: { baseUrl: 'https://relay.example/v1', auth: 'api_key', env: {} }, openai: null,
  models: [{ id: 'opus', label: 'Opus', contextWindow: null, maxOutput: null, efforts: [] }], defaultModel: 'opus', smallModel: 'opus',
  agents: ['claude', 'codex'], hasKey: true, revision: 1, createdAt: 1, updatedAt: 1
}
const USAGE: AgentUsage = {
  agent: 'claude', status: 'ok', plan: 'Max', error: null, updatedAt: Date.now(), resetCredits: null,
  windows: [
    { kind: 'session', model: null, usedPercent: 42, windowMinutes: 300, resetsAt: Date.now() + 90 * 60_000 },
    { kind: 'weekly', model: null, usedPercent: 81, windowMinutes: 10_080, resetsAt: Date.now() + 3 * 86_400_000 },
    { kind: 'weekly', model: 'Opus', usedPercent: 97, windowMinutes: 10_080, resetsAt: Date.now() + 3 * 86_400_000 }
  ]
}

function repo(path: string): Task['repos'][number] {
  return { path, worktreePath: null, branch: null, startRef: null, start: null }
}

function task(change: Partial<Task> = {}): Task {
  return {
    id: 'task-1', title: 't', slug: null, details: '', status: 'pending', repos: [repo('/Users/me/web')], dependsOn: [], agent: 'claude',
    derivedFrom: null, abandonReason: null, attempts: [], source: null, sourceSnapshot: null, images: [], awaitingInput: false,
    conversationId: null, plan: null, launch: {}, createdAt: 1, updatedAt: 2, ...change
  }
}

function conversation(change: Partial<Conversation> = {}): Conversation {
  return {
    id: ID, title: 'Fix the login page', titleLocked: false, agent: 'claude', workspacePath: '/Users/me/web', projectPaths: ['/Users/me/web'],
    managedWorkspace: false, sessionId: 'session-1', createdAt: 1, updatedAt: 2, chat: { turn: 'idle' }, ...change
  }
}

const base = { stageId: STAGE, revision: 0, at: 10 }
const ITEMS: ChatItem[] = [
  { ...base, id: 'u1', kind: 'user', text: 'Why does login fail?', images: [], delivery: 'submitted' },
  { ...base, id: 'a1', kind: 'assistant', text: 'Looking', streaming: true },
  {
    ...base, id: 't1', kind: 'tool', name: 'Bash', title: 'npm test', input: 'npm test', status: 'done', output: 'ok',
    execution: { status: 'failed', exitCode: 1 }, diffs: []
  },
  {
    ...base, id: 'p1', kind: 'approval', requestId: 'req-1', tool: 'Bash', title: 'rm -rf build', detail: null, toolItemId: null,
    decisions: ['allow', 'allowForSession', 'deny'], resolution: null
  },
  {
    ...base, id: 's', kind: 'state', permissionMode: 'ask', permissionModes: ['ask', 'plan'], model: 'opus', models: [
      { id: 'opus', label: 'Opus', description: null, efforts: [], isDefault: true }
    ], effort: null, context: { used: 50000, window: 200000 }, todos: [], activity: null, turnUsage: null, queued: null, queue: [], steerable: true, commands: []
  }
]

// A kind a newer core may send, which this app cannot know; typed as an item only to be sent.
const FUTURE_ITEM: ChatItem = JSON.parse(JSON.stringify({ ...base, id: 'n9', kind: 'futureThing', whatever: true }))

class MemoryStore implements SessionStore {
  readonly secrets = new Map<string, string>()
  readonly files = new Map<string, string>()
  readSecret(name: string) {
    return this.secrets.get(name) ?? null
  }
  writeSecret(name: string, value: string) {
    this.secrets.set(name, value)
  }
  read(name: string) {
    return this.files.get(name) ?? null
  }
  write(name: string, value: string) {
    this.files.set(name, value)
  }
  readFile(name: string) {
    return this.files.get(`file:${name}`) ?? null
  }
  writeFile(name: string, value: string) {
    this.files.set(`file:${name}`, value)
  }
  deleteFile(name: string) {
    this.files.delete(`file:${name}`)
  }
}

describe('the HarmonyOS app\'s session against the real gateway', () => {
  beforeAll(() => useResourceWords())

  let computer: TestComputer
  let held: Conversation
  let sent: RpcParams<'conversations.send'>[]
  let answered: RpcParams<'conversations.respond'>[]
  let reads: number[]
  let switched: Array<string | null>
  let steps: string[]
  let tasks: Task[]
  let created: RpcParams<'tasks.create'>[]
  let upload: { size: number; chunks: Array<{ offset: number; bytes: Buffer }> } | null
  let catalogs: string[]
  const sessions: Session[] = []

  function session(store: SessionStore = new MemoryStore()): Session {
    const made = new Session({ socket: nodeSocket, random, store, hello: HELLO, now: () => Date.now() })
    sessions.push(made)
    made.boot()
    return made
  }

  async function paired(made: Session): Promise<void> {
    const pairing = await computer.mobile.beginPairing()
    let shown = ''
    const pairingDone = made.pair(pairing.uri, (code) => (shown = code))
    const request = await until(() => computer.mobile.status().pairing?.request ?? undefined)
    expect(request.code).toBe(shown)
    computer.mobile.confirmPairing(pairing.id, 'operate')
    expect(await pairingDone).toBeNull()
  }

  beforeEach(async () => {
    held = conversation()
    sent = []
    answered = []
    reads = []
    switched = []
    steps = []
    tasks = [task({ id: 'task-1', title: 'Ship the phone app', status: 'pending', launch: { permissionMode: 'acceptEdits' } }), task({ id: 'task-2', title: 'Write docs', status: 'review', dependsOn: [] })]
    upload = null
    created = []
    catalogs = []
    const implemented: Partial<RpcHandlers> = {
      'conversations.list': () => [held],
      'conversations.watchChat': () => ({ items: ITEMS, before: null }),
      'conversations.unwatchChat': () => ({ ok: true }),
      'conversations.send': (params) => {
        sent.push(params)
        steps.push(`send ${params.id}`)
        return { ok: true }
      },
      'conversations.respond': (params) => {
        answered.push(params)
        return { ok: true }
      },
      'conversations.continue': ({ id }) => {
        steps.push(`continue ${id}`)
        held = conversation({ ...held, id, sessionId: 'session-2' })
        return held
      },
      'modelProviders.list': () => [PROVIDER],
      'usage.list': () => [USAGE],
      'conversations.setModelProvider': ({ modelProvider }) => {
        switched.push(modelProvider)
        held = conversation({ modelProvider })
        return held
      },
      'projects.recent': () => ['/Users/me/web', '/Users/me/api'],
      'projects.branches': ({ path }) => ({ path, git: path === '/Users/me/web', branch: null, changes: 0, refs: [], elsewhere: {}, sharedWith: [] }),
      'system.environment': () => ENVIRONMENT,
      'conversations.chatCatalog': ({ agent, modelProvider }) => {
        catalogs.push(`${agent}:${modelProvider ?? ''}`)
        return agent === 'codex' ? { models: [{ id: 'gpt', label: 'GPT', description: null, efforts: ['low', 'high'], isDefault: true }] } : null
      },
      'conversations.create': (params) => {
        steps.push(`create ${JSON.stringify(params)}`)
        held = conversation({ id: NEW_ID, agent: params.agent, projectPaths: params.projectPaths, sessionId: null })
        return held
      },
      'conversations.handoff': (params) => {
        steps.push(`handoff ${JSON.stringify(params)}`)
        held = conversation({ agent: params.agent })
        return held
      },
      'tasks.list': () => tasks,
      'tasks.create': (params) => {
        created.push(params)
        const made = task({ id: 'task-new', title: params.title, details: params.details ?? '', repos: (params.repos ?? []).map((path) => repo(path)), agent: params.agent ?? null })
        tasks.push(made)
        return made
      },
      'tasks.start': (params) => {
        steps.push(`task.start ${JSON.stringify(params)}`)
        return task({ ...tasks[0]!, status: 'running', conversationId: ID })
      },
      'tasks.resumeChat': ({ id }) => {
        steps.push(`task.resume ${id}`)
        const current = tasks.find((each) => each.id === id)!
        if (current.status === 'abandoned') throw new Rejection('abandoned')
        held = conversation({ ...held, sessionId: 'session-2' })
        computer.server.broadcast('conversations.changed', { conversation: held })
        return task({ ...current, status: 'running' })
      },
      'tasks.move': (params) => {
        steps.push(`task.move ${JSON.stringify(params)}`)
        return task({ ...tasks[0]!, status: 'done' })
      },
      'tasks.cancel': (params) => {
        steps.push(`task.cancel ${JSON.stringify(params)}`)
        return task({ ...tasks[0]!, status: 'abandoned' })
      },
      'conversations.sendQueued': (params) => {
        steps.push(`sendQueued ${params.ref}${params.now ? ' now' : ''}`)
        return { ok: true }
      },
      'attachments.begin': ({ size }) => {
        upload = { size, chunks: [] }
        return { uploadId: 'up-1' }
      },
      'attachments.append': ({ uploadId, offset, data }) => {
        if (uploadId !== 'up-1' || upload === null) throw new Rejection('no-upload')
        upload.chunks.push({ offset, bytes: Buffer.from(data, 'base64') })
        return { ok: true }
      },
      'attachments.commit': () => {
        const whole = Buffer.concat(upload!.chunks.map((chunk) => chunk.bytes))
        if (whole.length !== upload!.size) throw new Rejection('size-mismatch')
        return { id: `${createHash('sha256').update(whole).digest('hex')}.jpg`, mime: 'image/jpeg', size: whole.length, width: 800, height: 600 }
      },
      'attachments.stat': ({ id }) => {
        if (id !== PICTURE_ID) throw new Rejection('not-found')
        return { id, mime: 'image/png', size: PICTURE.length, width: 640, height: 480 }
      },
      'attachments.read': ({ id, offset, length }) => {
        if (id !== PICTURE_ID) throw new Rejection('not-found')
        reads.push(offset)
        return { data: Buffer.from(PICTURE.subarray(offset, offset + length)).toString('base64') }
      }
    }
    computer = await startComputer(implemented, null, ['mobile-task-chat-resume'])
  })

  afterEach(async () => {
    sessions.splice(0).forEach((each) => each.close())
    await computer.close()
  })

  it('pairs, keeps the computer and its key, and lists what waits on the user', async () => {
    const store = new MemoryStore()
    held = conversation({ chat: { turn: 'awaiting', request: { requestId: 'req-1', kind: 'approval', tool: 'Bash', title: 'rm -rf build', decisions: ['allow', 'deny'], open: 1 } } })
    const phone = session(store)
    await paired(phone)
    expect(phone.status).toBe('online')
    expect(phone.canOperate()).toBe(true)
    expect(phone.computers).toMatchObject([{ name: 'Studio', hosts: ['127.0.0.1'], access: 'operate' }])
    await until(() => (phone.conversations.size > 0 ? true : undefined))
    const shown = phone.conversations.get(ID)!
    expect(listed(shown) && conversationWaiting(shown)).toBe(true)
    expect(shown.request).toMatchObject({ requestId: 'req-1', kind: 'approval', title: 'rm -rf build' })
    // The same key and computers after a restart: it connects without pairing again.
    phone.disconnect()
    const again = session(store)
    await until(() => (again.status === 'online' ? true : undefined))
    expect(again.welcome?.deviceId).toBe(phone.welcome?.deviceId)
  })

  it('shows a chat as it streams, sends in order, and answers an approval', async () => {
    const phone = session()
    await paired(phone)
    await phone.watch(ID)
    const items = phone.chatItems(ID)
    expect(items.map((item) => item.kind)).toEqual(['user', 'assistant', 'tool', 'approval', 'state'])
    expect(items[2]!.tool).toMatchObject({ name: 'Bash', execution: 'failed', exitCode: 1 })
    expect(latestState(items)).toMatchObject({ permissionMode: 'ask', models: [{ id: 'opus', label: 'Opus' }], contextUsed: 50000 })
    expect(openRequest(items)?.approval).toMatchObject({ requestId: 'req-1', decisions: ['allow', 'allowForSession', 'deny'] })

    computer.server.broadcast('conversations.chatDelta', { conversationId: ID, stageId: STAGE, itemId: 'a1', append: ' at the cookie.' })
    await until(() => (phone.chatItems(ID)[1]!.text === 'Looking at the cookie.' ? true : undefined))
    computer.server.broadcast('conversations.chatItems', {
      conversationId: ID,
      items: [{ ...base, id: 'a1', revision: 1, kind: 'assistant', text: 'Looking at the cookie. Fixed.', streaming: false }, FUTURE_ITEM]
    })
    await until(() => (phone.chatItems(ID).length === 6 ? true : undefined))
    expect(phone.chatItems(ID)[1]).toMatchObject({ text: 'Looking at the cookie. Fixed.', streaming: false })
    // An item a newer core sends that this app cannot read says to look on the computer.
    expect(phone.chatItems(ID)[5]).toMatchObject({ kind: 'notice', text: STRINGS.get('unsupported_item') })

    phone.submit(ID, ' first ')
    phone.submit(ID, 'second')
    expect(phone.chatItems(ID).slice(-2).map((item) => item.text)).toEqual(['first', 'second'])
    await until(() => (sent.length === 2 ? true : undefined))
    expect(sent.map((each) => each.text)).toEqual(['first', 'second'])
    expect(sent[0]!.queue).toBe(true)
    expect(sent[0]!.ref).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    await until(() => (phone.delivery(ID, `u:${sent[1]!.ref}`)?.phase === 'sent' ? true : undefined))
    // Once the chat holds it as submitted, the phone's own copy goes.
    computer.server.broadcast('conversations.chatItems', { conversationId: ID, items: [{ ...base, id: `u:${sent[0]!.ref}`, kind: 'user', text: 'first', images: [], delivery: 'submitted' }] })
    await until(() => (phone.delivery(ID, `u:${sent[0]!.ref}`) === null ? true : undefined))

    expect(await phone.respond(ID, 'req-1', 'allow', null, null, null)).toBe(true)
    expect(answered).toEqual([{ id: ID, requestId: 'req-1', decision: 'allow' }])
    expect(await phone.respond(ID, 'q-1', 'allow', null, null, new Map([['which', ['b']]]))).toBe(true)
    expect(answered[1]).toEqual({ id: ID, requestId: 'q-1', decision: 'allow', answers: { which: ['b'] } })
  })

  it('starts a stopped conversation before sending, and says so when the computer refuses', async () => {
    held = conversation({ sessionId: null })
    const phone = session()
    await paired(phone)
    await until(() => (phone.conversations.size > 0 ? true : undefined))
    phone.submit(ID, 'go on')
    await until(() => (sent.length === 1 ? true : undefined))
    expect(phone.conversations.get(ID)?.sessionId).toBe('session-2')
    expect(await phone.respond(ID, 'req-1', 'deny', null, null, null)).toBe(true)
    // Not implemented in this test computer: core refuses, and the user is told.
    await phone.interrupt(ID)
    expect(phone.notice).toMatch(/^出错了：/)
  })

  it.each([
    { status: 'running', sessionId: null, expected: ['task.resume task-1', `send ${ID}`] },
    { status: 'review', sessionId: 'session-1', expected: ['task.resume task-1', `send ${ID}`] },
    { status: 'running', sessionId: 'session-1', expected: [`send ${ID}`] },
    { status: 'abandoned', sessionId: null, expected: ['task.resume task-1'] }
  ] as const)('sends to a $status task with session $sessionId', async ({ status, sessionId, expected }) => {
    tasks[0] = task({ status, conversationId: ID })
    held = conversation({ taskId: tasks[0].id, sessionId })
    const phone = session()
    await paired(phone)
    await until(() => phone.tasks.get(tasks[0]!.id))
    const images = [{ id: PICTURE_ID, width: 640, height: 480 }]
    phone.submit(ID, 'go on', images)
    const message = phone.chatItems(ID).at(-1)!
    const phase = status === 'abandoned' ? 'notSent' : 'sent'
    await until(() => phone.delivery(ID, message.id)?.phase === phase ? true : undefined)
    expect(steps).toEqual(expected)
    if (status === 'abandoned') {
      expect(phone.delivery(ID, message.id)?.error).toBe(STRINGS.get('task_status_abandoned'))
      expect(phone.takeBack(ID, message.id.slice(2))).toMatchObject({ text: 'go on', images })
    } else {
      expect(sent[0]).toMatchObject({ id: ID, text: 'go on', images: [PICTURE_ID], queue: true })
      expect(phone.tasks.get(tasks[0].id)?.status).toBe('running')
    }
  })

  it('goes offline when the network drops, comes back by itself, and stops when revoked', async () => {
    const phone = session()
    await paired(phone)
    await phone.watch(ID)
    dropSockets()
    await until(() => (phone.status === 'offline' ? true : undefined))
    // Reconnects after a short wait, and reads the chat being looked at again.
    await until(() => (phone.status === 'online' ? true : undefined), 5_000)
    await until(() => (phone.chatItems(ID).length === 5 ? true : undefined))
    computer.mobile.revoke(phone.welcome!.deviceId)
    await until(() => (phone.status === 'revoked' ? true : undefined))
    expect(phone.conversations.size).toBe(0)
  })

  it('reads a chat image in chunks, once, and gives none for one the computer does not have', async () => {
    const phone = session()
    await paired(phone)
    const [first, again] = await Promise.all([phone.image(PICTURE_ID), phone.image(PICTURE_ID)])
    expect(first).toMatchObject({ mime: 'image/png', width: 640, height: 480 })
    expect(Buffer.from(first!.bytes).equals(Buffer.from(PICTURE))).toBe(true)
    expect(again).toBe(first)
    expect(reads).toEqual([0, 512 * 1024, 1024 * 1024])
    expect(await phone.image(`${'cd'.repeat(32)}.png`)).toBeNull()
  })

  it('reads the computer\'s providers and usage, follows their changes, and switches a conversation\'s provider', async () => {
    const phone = session()
    await paired(phone)
    // Providers only where the computer says it lets a phone pick one; this test computer says not.
    expect(phone.providersSupported()).toBe(false)
    await until(() => (phone.usage !== null ? true : undefined))
    expect(phone.usage).toMatchObject([{ agent: 'claude', plan: 'Max', windows: [{ kind: 'session', usedPercent: 42 }, { kind: 'weekly' }, { model: 'Opus' }] }])
    const tightest = tightestWindow(phone.usage![0]!, Date.now())
    expect(tightest).toMatchObject({ kind: 'weekly', usedPercent: 81, model: null })
    expect(usedText(tightest!)).toBe('已用 81%')
    expect(resetText(tightest!, Date.now(), true)).toBe('3 天后重置')
    computer.server.broadcast('usage.changed', { usage: { ...USAGE, windows: [{ ...USAGE.windows[0]!, usedPercent: 100 }] } })
    await until(() => (phone.usage?.[0]?.windows.length === 1 ? true : undefined))
    expect(phone.usage).toHaveLength(1)
    expect(percentText(phone.usage![0]!.windows[0]!)).toBe('已用完')
    computer.server.broadcast('modelProviders.changed', { providers: [PROVIDER] })
    await until(() => (phone.providers.length > 0 ? true : undefined))
    expect(providerServes(phone.providers[0]!, 'claude')).toBe(true)
    expect(providerServes(phone.providers[0]!, 'codex')).toBe(false)
    await until(() => (phone.conversations.size > 0 ? true : undefined))
    await phone.switchProvider(ID, 'custom-942a7d')
    expect(switched).toEqual(['custom-942a7d'])
    expect(phone.conversations.get(ID)?.modelProvider).toBe('custom-942a7d')
  })

  it('switches between paired computers, keeping each one\'s own state, and forgets one', async () => {
    const store = new MemoryStore()
    const phone = session(store)
    await paired(phone)
    const first = phone.current!
    await until(() => (phone.conversations.size > 0 ? true : undefined))
    const other = await startComputer({ 'conversations.list': () => [], 'usage.list': () => [] })
    try {
      const pairing = await other.mobile.beginPairing()
      const pairingDone = phone.pair(pairing.uri, () => {})
      await until(() => other.mobile.status().pairing?.request ?? undefined)
      other.mobile.confirmPairing(pairing.id, 'view')
      expect(await pairingDone).toBeNull()
      expect(phone.computers.map((each) => each.key)).toHaveLength(2)
      expect(phone.current).not.toBe(first)
      expect(phone.canOperate()).toBe(false)
      await until(() => (phone.status === 'online' && phone.conversations.size === 0 ? true : undefined))
      await phone.connect(first)
      await until(() => (phone.status === 'online' && phone.conversations.size > 0 ? true : undefined))
      expect(phone.canOperate()).toBe(true)
      phone.forget(first)
      expect(phone.current).toBeNull()
      expect(phone.computers).toHaveLength(1)
      expect(JSON.parse(store.files.get('computers')!)).toHaveLength(1)
    } finally {
      phone.close()
      await other.close()
    }
  })

  it('locks on open when asked, and after a minute away, but not after a moment', async () => {
    const store = new MemoryStore()
    let now = 1_000_000
    const phone = new Session({ socket: nodeSocket, random, store, hello: HELLO, now: () => now })
    sessions.push(phone)
    phone.boot()
    expect(phone.locked).toBe(false)
    phone.setLockOnOpen(true)
    phone.setActive(false)
    now += 30_000
    phone.setActive(true)
    expect(phone.locked).toBe(false)
    phone.setActive(false)
    now += 61_000
    phone.setActive(true)
    expect(phone.locked).toBe(true)
    phone.unlock()
    const reopened = new Session({ socket: nodeSocket, random, store, hello: HELLO, now: () => now })
    sessions.push(reopened)
    reopened.boot()
    expect(reopened.locked).toBe(true)
  })

  it('offers the agents the computer can run, and starts a conversation the way the desktop does', async () => {
    const phone = session()
    await paired(phone)
    expect(await phone.recentProjects()).toEqual(['/Users/me/web', '/Users/me/api'])
    // Signed in, or not known to need it; not signed out, missing or broken.
    expect(await phone.readyAgents()).toEqual(['claude', 'codex'])
    expect(await phone.isGitProject('/Users/me/web')).toBe(true)
    expect(await phone.isGitProject('/Users/me/api')).toBe(false)
    const models = await phone.agentModels('codex', null)
    expect(models).toMatchObject([{ id: 'gpt', efforts: ['low', 'high'], isDefault: true }])
    expect(await phone.agentModels('claude', 'custom-942a7d')).toBeNull()
    expect(catalogs).toEqual(['codex:', 'claude:custom-942a7d'])
    const id = await phone.startConversation({
      agent: 'codex', projectPaths: ['/Users/me/web', '/Users/me/api'], worktree: true, text: 'fix the login',
      permissionMode: 'acceptEdits', modelProvider: null, model: 'gpt', effort: null
    })
    expect(id).toBe(NEW_ID)
    await until(() => (sent.length === 1 ? true : undefined))
    expect(steps).toEqual([
      `create ${JSON.stringify({ agent: 'codex', projectPaths: ['/Users/me/web', '/Users/me/api'], worktree: true, allowBypass: true, permissionMode: 'acceptEdits', deferStart: true, model: 'gpt' })}`,
      `continue ${NEW_ID}`,
      `send ${NEW_ID}`
    ])
    expect(sent[0]).toMatchObject({ id: NEW_ID, text: 'fix the login', queue: true })
    expect(phone.conversations.get(NEW_ID)).toMatchObject({ agent: 'codex', sessionId: 'session-2' })
  })

  it('hands a conversation to another agent with a note, stopping the running one when asked', async () => {
    const phone = session()
    await paired(phone)
    await until(() => (phone.conversations.size > 0 ? true : undefined))
    // The test computer does not say it takes handoffs from a phone.
    expect(phone.canHandOff()).toBe(false)
    expect(await phone.handOff(ID, { agent: 'codex', note: 'go on', stopRunning: true, permissionMode: 'ask', modelProvider: null, model: null, effort: null })).toBe(true)
    expect(steps).toEqual([`handoff ${JSON.stringify({ id: ID, agent: 'codex', note: 'go on', stopRunning: true, allowBypass: true, permissionMode: 'ask', model: null, effort: null })}`])
    expect(phone.conversations.get(ID)?.agent).toBe('codex')
  })

  it('shows the task board, follows its changes, and starts, finishes, cancels and creates tasks', async () => {
    const phone = session()
    await paired(phone)
    await until(() => (phone.tasks.size === 2 ? true : undefined))
    const first = phone.tasks.get('task-1')!
    expect(startBlocker(first, phone.tasks)).toBeNull()
    expect(startMode(first, phone.tasks)).toBe('acceptEdits')
    // A task that builds on one not yet accepted only plans.
    const dependent = { ...first, dependsOn: ['task-2'] }
    expect(startMode(dependent, phone.tasks)).toBe('plan')
    expect(startBlocker({ ...dependent, conversationId: ID }, phone.tasks)).toBe('planning')
    expect(startBlocker({ ...first, repos: [] }, phone.tasks)).toBe('missing-repo')
    expect(startBlocker({ ...first, sourceInvestigationOnly: true }, phone.tasks)).toBe('missing-repo')
    expect(canMarkDone(phone.tasks.get('task-2')!)).toBe(true)
    expect(canCancel({ ...first, status: 'done' })).toBe(false)
    expect(await phone.startTask('task-1', 'acceptEdits')).toMatchObject({ status: 'running', conversationId: ID })
    expect(await phone.finishTask('task-1')).toMatchObject({ status: 'done' })
    expect(await phone.cancelTask('task-1')).toMatchObject({ status: 'abandoned' })
    const made = await phone.createTask({ title: 'New one', details: '', repos: ['/Users/me/web'], agent: 'codex', modelProvider: null, model: 'gpt', effort: null })
    expect(made).toMatchObject({ id: 'task-new', title: 'New one', agent: 'codex' })
    expect(steps).toEqual([
      `task.start ${JSON.stringify({ id: 'task-1', allowBypass: true, permissionMode: 'acceptEdits' })}`,
      `task.move ${JSON.stringify({ id: 'task-1', status: 'done' })}`,
      `task.cancel ${JSON.stringify({ id: 'task-1' })}`
    ])
    expect(created).toEqual([{ title: 'New one', repos: ['/Users/me/web'], agent: 'codex', launch: { modelProvider: null, model: 'gpt', effort: null } }])
    computer.server.broadcast('tasks.changed', { task: task({ id: 'task-3', title: 'From the computer' }) })
    await until(() => (phone.tasks.has('task-3') ? true : undefined))
    computer.server.broadcast('tasks.deleted', { id: 'task-3' })
    await until(() => (!phone.tasks.has('task-3') ? true : undefined))
  })

  it('uploads a picture in chunks and sends it with a message, and lets a held message go', async () => {
    const phone = session()
    await paired(phone)
    const bytes = Uint8Array.from({ length: 512 * 1024 + 4321 }, (_, index) => (index * 31 + 7) % 256)
    const image = await phone.uploadImage(bytes, 800, 600)
    expect(upload!.chunks.map((chunk) => chunk.offset)).toEqual([0, 512 * 1024])
    expect(image).toEqual({ id: `${createHash('sha256').update(bytes).digest('hex')}.jpg`, width: 800, height: 600 })
    phone.submit(ID, '', [image!])
    await until(() => (sent.length === 1 ? true : undefined))
    expect(sent[0]).toMatchObject({ id: ID, text: '', images: [image!.id] })
    // The local copy shows the picture until the chat holds the message.
    expect(phone.chatItems(ID).at(-1)?.images).toEqual([image])
    await phone.releaseQueued(ID, 'queued-ref')
    expect(steps).toContain('sendQueued queued-ref')
    // 「立刻插入」: a new message into the running turn, and a waiting one taken out of the queue into it.
    phone.submit(ID, 'also check the cookie', [], true)
    await until(() => (sent.length === 2 ? true : undefined))
    expect(sent[1]).toMatchObject({ id: ID, text: 'also check the cookie', steer: true })
    expect(sent[1]!.queue).toBeUndefined()
    await phone.insertQueued(ID, 'queued-ref')
    expect(steps).toContain('sendQueued queued-ref now')
  })

  it('keeps the list and the chats opened lately for reading offline, and drops them when forgotten', async () => {
    const store = new MemoryStore()
    const phone = session(store)
    await paired(phone)
    await phone.watch(ID)
    const key = phone.current!
    await until(() => (store.files.has(`file:cache-${key.slice(0, 43)}.json`) ? true : undefined), 3_000)
    phone.close()
    // Another start, with the computer gone: what was kept shows at once.
    await computer.close()
    const offline = session(store)
    await until(() => (offline.conversations.size > 0 ? true : undefined))
    expect(offline.conversations.get(ID)?.title).toBe('Fix the login page')
    expect(offline.chatItems(ID).map((item) => item.kind)).toEqual(['user', 'assistant', 'tool', 'approval', 'state'])
    expect(offline.chats.get(ID)?.truncated).toBe(true)
    offline.forget(key)
    expect(store.files.has(`file:cache-${key.slice(0, 43)}.json`)).toBe(false)
    // The suite's own computer is closed above; start another for afterEach to close.
    computer = await startComputer({})
  })

  it('re-validates cached conversations and chats on offline boot, filling missing fields and skipping corrupt entries', async () => {
    expect(readCache('not json')).toBeNull()
    expect(readCache(JSON.stringify({ v: 2, conversations: [], chats: [] }))).toBeNull()
    expect(readCache(JSON.stringify({ v: 1, conversations: {}, chats: [] }))).toBeNull()
    expect(readCache(JSON.stringify({ v: 1, conversations: [], chats: {} }))).toBeNull()

    const deduped = readCache(JSON.stringify({
      v: 1,
      conversations: [
        { id: ID, title: 'Older', agent: 'claude' },
        { id: ID, title: 'Newer', agent: 'claude' }
      ],
      chats: [
        { id: '', items: [] },
        { id: ID, items: [{ id: 'u1', stageId: STAGE, kind: 'user', text: 'first' }] },
        { id: ID, items: [{ id: 'u2', stageId: STAGE, kind: 'user', text: 'second' }] }
      ]
    }))
    expect(deduped?.conversations.map((item) => [item.id, item.title])).toEqual([[ID, 'Newer']])
    expect(deduped?.chats.map((chat) => [chat.id, chat.items.map((item) => item.id)])).toEqual([[ID, ['u2']]])

    const store = new MemoryStore()
    const phone = session(store)
    await paired(phone)
    const key = phone.current!
    phone.close()
    await computer.close()

    // Overwrite the cache file with an older build's shape mixed with corrupt entries.
    store.writeFile(`cache-${key.slice(0, 43)}.json`, JSON.stringify({
      v: 1,
      conversations: [
        { id: ID, title: 'Legacy cached chat', agent: 'claude' },
        { title: 'missing id and agent' },
        42
      ],
      chats: [
        'not-a-chat',
        { id: 'no-items', items: 'bad' },
        {
          id: ID,
          items: [
            { id: 'u1', stageId: STAGE, kind: 'user', text: 'saved offline' },
            { id: 'bad-tool', stageId: STAGE, kind: 'tool', tool: null },
            { id: 'unknown', stageId: STAGE, kind: 'hologram' },
            { id: 'st1', stageId: STAGE, kind: 'state', state: { permissionMode: 'default' } }
          ]
        }
      ]
    }))

    const offline = session(store)
    await until(() => (offline.conversations.size > 0 ? true : undefined))
    expect([...offline.conversations.keys()]).toEqual([ID])
    expect(offline.conversations.get(ID)).toMatchObject({
      id: ID,
      title: 'Legacy cached chat',
      agent: 'claude',
      projectPaths: [],
      permissionMode: null,
      providerChangePending: false
    })
    expect(offline.chatItems(ID).map((item) => item.id)).toEqual(['u1', 'st1'])
    expect(offline.chatItems(ID)[1]!.state).toMatchObject({ permissionMode: 'default', todos: [], commands: [], queue: [] })
    computer = await startComputer({})
  })

  it('gives a computer that pushes to HarmonyOS this phone\'s token, and takes it back when forgotten', async () => {
    const withToken = (store: SessionStore = new MemoryStore()): Session => {
      const made = new Session({ socket: nodeSocket, random, store, hello: HELLO, now: () => Date.now(), pushToken: async () => 'MAMzLg-harmony-token-1' })
      sessions.push(made)
      made.boot()
      return made
    }
    // One without a Huawei account to push with is given nothing.
    const first = withToken()
    await paired(first)
    await until(() => (first.status === 'online' ? true : undefined))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(computer.store.settings().subscriptions).toEqual({})
    first.close()
    await computer.close()
    const sent: string[] = []
    computer = await startComputer({ 'conversations.list': () => [], 'tasks.list': () => [], 'usage.list': () => [] }, async (token) => {
      sent.push(token)
      return 'sent'
    })
    const phone = withToken()
    await paired(phone)
    const deviceId = phone.welcome!.deviceId
    await until(() => (computer.store.settings().subscriptions[deviceId] ? true : undefined))
    expect(computer.store.settings().subscriptions[deviceId]).toEqual({ harmony: 'MAMzLg-harmony-token-1' })
    expect(computer.mobile.status().devices.find((device) => device.id === deviceId)?.push).toBe(true)
    phone.forget(phone.current!)
    await until(() => (computer.store.settings().subscriptions[deviceId] ? undefined : true))
  })

  it('opens the conversation a tapped push names, on its computer, and only on a paired one', async () => {
    const phone = session()
    await paired(phone)
    const key = phone.current!
    await until(() => (phone.status === 'online' ? true : undefined))
    expect(phone.openLink(`antumi://chat?c=${encodeURIComponent('someone-else')}&id=${ID}`)).toBe(false)
    expect(phone.openLink('https://example.com')).toBe(false)
    expect(phone.takeOpening()).toBeNull()
    phone.disconnect()
    expect(phone.openLink(`antumi://chat?c=${encodeURIComponent(key)}&id=${ID}`)).toBe(true)
    await until(() => (phone.status === 'online' ? true : undefined))
    expect(phone.takeOpening()).toBe(ID)
    expect(phone.takeOpening()).toBeNull()
  })

  it('translates a reply only where the computer lets phones, once per language, and turns back to the original', async () => {
    // An older computer says translate, for its desktop, but takes no phone's call.
    const older = session()
    await paired(older)
    await until(() => (older.status === 'online' ? true : undefined))
    expect(older.translateSupported()).toBe(false)
    older.close()
    await computer.close()
    const asked: string[] = []
    computer = await startComputer({
      'conversations.list': () => [], 'tasks.list': () => [], 'usage.list': () => [],
      'conversations.translate': ({ text, to }) => {
        asked.push(`${to}:${text}`)
        return { text: '登录按钮在手机上点不动。', model: 'haiku' }
      }
    }, null, ['translate', 'mobile-translate'])
    const phone = session()
    await paired(phone)
    await until(() => (phone.status === 'online' ? true : undefined))
    expect(phone.translateSupported()).toBe(true)
    const reply = 'The login button does not respond on mobile.'
    await phone.translate(ID, 'stage/a1', reply)
    expect(phone.translation(ID, 'stage/a1')).toMatchObject({ state: 'done', text: '登录按钮在手机上点不动。', model: 'haiku' })
    // Asked again, it is not translated twice.
    await phone.translate(ID, 'stage/a1', reply)
    expect(asked).toEqual([`zh-CN:${reply}`])
    phone.toggleOriginal(ID, 'stage/a1')
    expect(phone.showingOriginal(ID, 'stage/a1')).toBe(true)
    // Another language is a translation of its own.
    phone.setTranslateTo('ja')
    expect(phone.translation(ID, 'stage/a1')).toBeNull()
    expect(phone.showingOriginal(ID, 'stage/a1')).toBe(false)
  })

  it('shows the conversation\'s to-dos and stops background work only where the computer lets phones', async () => {
    // A computer that keeps to-dos but does not let phones read them: the phone asks nothing.
    const older = session()
    await paired(older)
    await until(() => (older.status === 'online' ? true : undefined))
    older.watch(ID)
    await until(() => (older.chats.has(ID) ? true : undefined))
    expect(older.todosShown()).toBe(false)
    expect(older.backgroundStoppable()).toBe(false)
    expect(older.todosOf(ID)).toEqual([])
    older.close()
    await computer.close()

    const group = (done: boolean): TodoGroup => ({
      id: 'g1', title: '上线前', note: '可选', createdAt: 1, updatedAt: done ? 3 : 2,
      items: [
        { id: 'i1', text: '在手机上试一遍', owner: 'user', done: done, createdAt: 1, doneAt: done ? 3 : null },
        { id: 'i2', text: '补上测试', owner: 'agent', done: false, createdAt: 1, doneAt: null }
      ]
    })
    const checked: string[] = []
    const stopped: string[] = []
    const running = {
      ...base, id: 'bg1', kind: 'tool' as const, name: 'Bash', title: 'npm run dev', description: 'Dev server', input: 'npm run dev > dev.log 2>&1 &',
      status: 'running' as const, output: null, diffs: [], background: true, stoppable: true, backgroundLimitMs: 600_000
    }
    computer = await startComputer({
      'conversations.list': () => [conversation({ chat: { turn: 'running', betweenTurns: true } })],
      'tasks.list': () => [], 'usage.list': () => [],
      'conversations.watchChat': () => ({ items: [...ITEMS.filter((item) => item.kind !== 'approval'), running], before: null }),
      'conversations.unwatchChat': () => ({ ok: true }),
      'todos.list': () => [group(false)],
      'todos.check': ({ groupId, itemId, done }) => {
        checked.push(`${groupId}/${itemId ?? '*'}:${done}`)
        return [group(done)]
      },
      'conversations.stopBackground': ({ id, itemId }) => {
        stopped.push(`${id}/${itemId}`)
        return { ok: true }
      }
    }, null, ['conversation-todos', 'mobile-todos', 'mobile-background'])
    const phone = session()
    await paired(phone)
    await until(() => (phone.status === 'online' ? true : undefined))
    phone.watch(ID)
    await until(() => (phone.todosOf(ID).length > 0 ? true : undefined))
    expect(phone.todosShown()).toBe(true)
    expect(phone.todosOf(ID)[0]).toMatchObject({ id: 'g1', title: '上线前', note: '可选' })
    expect(openTodoCount(phone.todosOf(ID))).toBe(2)
    expect(phone.todosOf(ID)[0]!.items.map((item) => `${item.owner}:${item.text}`)).toEqual(['user:在手机上试一遍', 'agent:补上测试'])

    // Ticked from the phone, the list is what the computer answers.
    await phone.checkTodo(ID, 'g1', 'i1', true)
    expect(checked).toEqual(['g1/i1:true'])
    expect(openTodoCount(phone.todosOf(ID))).toBe(1)
    // Changed on the computer, the phone follows.
    computer.server.broadcast('todos.changed', { conversationId: ID, groups: [] })
    await until(() => (phone.todosOf(ID).length === 0 ? true : undefined))

    // Only background work left: it is listed, timed, and stopped on its own.
    const work = backgroundWork(phone.chats.get(ID)!.items)
    expect(work.map((each) => backgroundLabel(each.tool))).toEqual(['Dev server'])
    expect(bareCommand(work[0]!.tool.input!)).toBe('npm run dev')
    expect(limitAt(work[0]!)).toBe(base.at + 600_000)
    expect(phone.conversations.get(ID)!.betweenTurns).toBe(true)
    expect(phone.backgroundStoppable()).toBe(true)
    await phone.stopBackground(ID, 'bg1')
    expect(stopped).toEqual([`${ID}/bg1`])
    expect(phone.stoppingWork(ID, 'bg1')).toBe(true)
    // Once it reports stopped, it is no longer stopping.
    computer.server.broadcast('conversations.chatItems', { conversationId: ID, items: [{ ...running, status: 'interrupted', stopReason: 'user' }] })
    await until(() => (!phone.stoppingWork(ID, 'bg1') ? true : undefined))
    expect(backgroundWork(phone.chats.get(ID)!.items)).toEqual([])
  })

  it('looks up what @ and / offer through the gateway, only where the computer says it may', async () => {
    const asked: string[] = []
    const team = '44444444-4444-4444-8444-444444444444'
    computer = await startComputer({
      'conversations.list': () => [conversation({})],
      'tasks.list': () => [], 'usage.list': () => [],
      'conversations.searchFiles': ({ id, query }) => {
        asked.push(`files ${id} ${query}`)
        return [{ path: '/Users/me/web/src/login.ts', root: '/Users/me/web', relative: 'src/login.ts', kind: 'file' }]
      },
      'agentCalls.targets': ({ id }) => {
        asked.push(`agents ${id}`)
        return [{ profileId: null, name: 'Reviewer', description: 'reads diffs', agent: 'codex' as const, capability: null, readOnly: true, quota: { state: 'unknown' as const, window: null, stale: false } }]
      },
      'squadCalls.targets': ({ id }) => {
        asked.push(`teams ${id}`)
        const member = (id: string, capability: 'readOnly' | 'develop') => ({ id, name: id, agent: 'claude' as const, capability, role: '', model: null, effort: null, modelProvider: null, profileId: null })
        const lead = '66666666-6666-4666-8666-666666666666'
        const dev = '77777777-7777-4777-8777-777777777777'
        return [{ squad: { id: team, name: 'Web', description: '', instructions: '', members: [member(lead, 'readOnly'), member(dev, 'develop')], leaderId: lead, archivedAt: null, createdAt: 1, updatedAt: 1 }, reason: null, permissionMode: null, quotas: [] }]
      },
      'chatCommands.list': () => {
        asked.push('commands')
        return [{ id: '55555555-5555-4555-8555-555555555555', name: 'review', description: 'Review', prompt: 'Review $ARGUMENTS', projectPath: null, createdAt: 1 }]
      }
    }, null, ['mobile-mentions', 'direct-agent-calls', 'squad-calls'])
    const phone = session()
    await paired(phone)
    await until(() => (phone.status === 'online' ? true : undefined))
    expect(phone.mentionsSupported()).toBe(true)
    // The gateway lets an operating phone ask, and each answer arrives as core sent it.
    const files = await phone.searchFiles(ID, 'log')
    expect(files).toMatchObject([{ relative: 'src/login.ts', kind: 'file' }])
    const targets = await phone.callTargets(ID)
    expect(targets.agents).toMatchObject([{ name: 'Reviewer' }])
    expect(targets.squads).toMatchObject([{ squad: { id: team, name: 'Web' } }])
    expect(await phone.savedCommands()).toMatchObject([{ name: 'review' }])
    expect(asked).toEqual([`files ${ID} log`, `agents ${ID}`, `teams ${ID}`, 'commands'])
  })

  it('asks nothing of a computer that offers phones no @ and / lookups', async () => {
    computer = await startComputer({ 'conversations.list': () => [conversation({})], 'tasks.list': () => [], 'usage.list': () => [] })
    const phone = session()
    await paired(phone)
    await until(() => (phone.status === 'online' ? true : undefined))
    expect(phone.mentionsSupported()).toBe(false)
    expect(await phone.searchFiles(ID, 'log')).toBeNull()
    expect(await phone.savedCommands()).toBeNull()
  })

  it('tells a pairing code from anything else', async () => {
    const phone = session()
    expect(await phone.pair('https://example.com', () => {})).toBe(STRINGS.get('not_a_pairing_code'))
    expect(phone.computers).toEqual([])
  })

  it('stays on its computer while pairing another, and gives the pairing up when the user leaves', async () => {
    const phone = session()
    await paired(phone)
    const first = phone.current
    await until(() => (phone.conversations.size > 0 ? true : undefined))
    const other = await startComputer({ 'conversations.list': () => [], 'usage.list': () => [] })
    try {
      const pairing = await other.mobile.beginPairing()
      const pairingDone = phone.pair(pairing.uri, () => {})
      await until(() => other.mobile.status().pairing?.request ?? undefined)
      expect(phone.current).toBe(first)
      expect(phone.status).toBe('online')
      // Still live: the computer's news reaches it.
      computer.server.broadcast('conversations.changed', { conversation: conversation({ title: 'Still here' }) })
      await until(() => (phone.conversations.get(ID)?.title === 'Still here' ? true : undefined))
      phone.cancelPairing()
      expect(await pairingDone).toBe(STRINGS.get('pairing_cancelled'))
      expect(phone.computers).toHaveLength(1)
      expect(phone.current).toBe(first)
      expect(phone.status).toBe('online')
    } finally {
      await other.close()
    }
  })

  it('pairs again with the computer it is on', async () => {
    const phone = session()
    await paired(phone)
    const device = phone.welcome!.deviceId
    await until(() => (phone.conversations.size > 0 ? true : undefined))
    await paired(phone)
    await until(() => (phone.status === 'online' && phone.conversations.size > 0 ? true : undefined))
    expect(phone.computers).toHaveLength(1)
    expect(phone.welcome!.deviceId).toBe(device)
  })

  it('takes nothing from a forgotten computer\'s link while it takes the push back', async () => {
    await computer.close()
    computer = await startComputer({
      'conversations.list': () => [held],
      'usage.list': () => [],
      // The computer still talks on the old link before it answers.
      'mobile.setPush': () => {
        computer.server.broadcast('conversations.changed', { conversation: conversation({ id: NEW_ID, title: 'From the forgotten computer' }) })
        computer.server.broadcast('tasks.changed', { task: task({ id: 'task-9' }) })
        return new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 100))
      }
    }, null, ['mobile-push'])
    const store = new MemoryStore()
    const phone = session(store)
    await paired(phone)
    await until(() => (phone.conversations.size > 0 ? true : undefined))
    phone.forget(phone.current!)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(phone.conversations.size).toBe(0)
    expect(phone.tasks.size).toBe(0)
    expect([...store.files.keys()].filter((name) => name.startsWith('file:'))).toEqual([])
  })

  it('keeps the phone\'s key when the secret store cannot be read, rather than making a new one', async () => {
    const store = new MemoryStore()
    store.secrets.set('phone-key', 'kept')
    store.readSecret = () => {
      throw new Error('asset service busy')
    }
    const phone = session(store)
    expect(store.secrets.get('phone-key')).toBe('kept')
    expect(phone.notice).toBe(STRINGS.get('phone_key_unreadable'))
    expect(await phone.pair('https://example.com', () => {})).toBe(STRINGS.get('phone_key_unreadable'))
  })
})
