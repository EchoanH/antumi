import { afterEach, expect, it, vi } from 'vitest'
import { createRpcClient, type Conversation } from '@antumi/protocol'
import { useCore } from './core-store'
import { desktopPetHandlesPermissions, startNotifications } from './notifications'
import { usePreferences } from './preferences'

afterEach(() => vi.unstubAllGlobals())

it('sends the live failure through the system notification bridge once and honors focus and preference', () => {
  const notify = vi.fn(async () => {})
  const focused = vi.fn(() => false)
  vi.stubGlobal('window', { antumi: { notify, setBadge: vi.fn(async () => {}), onNotificationClick: vi.fn() } })
  vi.stubGlobal('document', { hasFocus: focused })
  startNotifications()
  usePreferences.setState({ notifications: true })
  const rpc = createRpcClient(() => {})
  rpc.on('conversations.workFailed', (workFailure) => useCore.setState({ workFailure }))
  const conversationId = '21d98f36-e912-44ca-b990-bbac0f48895b'
  const event = (id: string) => rpc.receive(JSON.stringify({
    jsonrpc: '2.0', method: 'conversations.workFailed', params: { id, conversationId, kind: 'member', reason: 'model-unavailable' }
  }))
  event('a'.repeat(64))
  event('a'.repeat(64))
  focused.mockReturnValue(true)
  event('b'.repeat(64))
  focused.mockReturnValue(false)
  event('b'.repeat(64))
  usePreferences.setState({ notifications: false })
  event('c'.repeat(64))
  expect(notify).toHaveBeenCalledExactlyOnceWith({
    title: 'Antumi', body: expect.stringMatching(/团队成员工作失败 · 模型服务不可用|team member’s work failed · Model service unavailable/), target: { kind: 'conversation', id: conversationId }
  })
})

it('lets the desktop pet replace request popups only with its active permission bubble', () => {
  vi.stubGlobal('window', { antumi: { desktopPetSync: vi.fn() } })
  const before = usePreferences.getState()
  usePreferences.setState({ petMode: 'desktop', petShowPermissionBubble: true, petDnd: false, island: 'requests' })
  expect(desktopPetHandlesPermissions()).toBe(true)
  for (const patch of [{ petDnd: true }, { petShowPermissionBubble: false }, { petMode: 'off' as const }, { petMode: 'in-app' as const }, { island: 'always' as const }, { island: 'off' as const }]) {
    usePreferences.setState({ petMode: 'desktop', petShowPermissionBubble: true, petDnd: false, island: 'requests', ...patch })
    expect(desktopPetHandlesPermissions()).toBe(false)
  }
  usePreferences.setState(before, true)
})

it('suppresses duplicate request popups and preserves the DND fallback', () => {
  const requestPopup = vi.fn(async () => {})
  vi.stubGlobal('window', { antumi: { desktopPetSync: vi.fn(async () => {}), requestPopup } })
  vi.stubGlobal('document', { hasFocus: () => false })
  const beforePreferences = usePreferences.getState()
  const conversation: Conversation = { id: 'pending', title: 'Pending', titleLocked: false, agent: 'claude', sessionId: 's', workspacePath: '/w', projectPaths: [], managedWorkspace: true, createdAt: 1, updatedAt: 1, chat: { turn: 'idle' } }
  usePreferences.setState({ petMode: 'desktop', petShowPermissionBubble: true, petDnd: false, island: 'requests' })
  useCore.setState({ conversations: { pending: conversation } })
  startNotifications()
  useCore.setState({ conversations: { pending: { ...conversation, chat: { turn: 'awaiting' } } } })
  expect(requestPopup).not.toHaveBeenCalled()
  useCore.setState({ conversations: { pending: conversation } })
  usePreferences.setState({ petDnd: true })
  useCore.setState({ conversations: { pending: { ...conversation, chat: { turn: 'awaiting' } } } })
  expect(requestPopup).toHaveBeenCalledExactlyOnceWith(true)
  usePreferences.setState(beforePreferences, true)
})
