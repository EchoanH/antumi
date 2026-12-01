import { afterEach, expect, it, vi } from 'vitest'
import { createRpcClient } from '@antumi/protocol'
import { useCore } from './core-store'
import { startNotifications } from './notifications'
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
