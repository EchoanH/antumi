import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, createRpcClient, type ChatCatalog, type ConversationConfiguration, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { ConversationDraft, initialDraftPicks, resolveDraftModel } from './ConversationDraft'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})
vi.mock('zustand', async (load) => {
  const zustand = await load<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

beforeEach(() => {
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: ['chat-images', 'source-investigate', 'source-investigate-images'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({ ...useCore.getInitialState(), rpc, conversationDraftIssue: { provider: 'demo', instance: 'default', source: 'Demo', key: 'D-1', title: 'Issue', url: 'https://example.test/issues/D-1' } }, true)
  saveComposerDraft(null, { ...EMPTY_DRAFT, images: [{ id: `${'a'.repeat(64)}.png`, width: 8, height: 6 }] })
})

describe('investigation draft images', () => {
  const render = () => renderToStaticMarkup(createElement(ConversationDraft))

  it('shows attached images with remove and add controls in an investigation draft', () => {
    const html = render()
    expect(html).toContain('chat-draft-source')
    expect(html).toContain('class="chat-images"')
    expect(html).toContain('class="chat-image-remove"')
    expect(html).toContain('class="chat-add-button"')
  })

  it('hides investigation image controls on older cores while ordinary drafts still support images', () => {
    const rpc = useCore.getState().rpc
    if (!rpc) throw new Error('missing test connection')
    useCore.setState({ rpc: { ...rpc, features: ['chat-images', 'source-investigate'] } })
    expect(render()).not.toContain('class="chat-add-button"')
    expect(render()).not.toContain('class="chat-images"')
    useCore.setState({ conversationDraftIssue: null })
    expect(render()).toContain('class="chat-add-button"')
    expect(render()).toContain('class="chat-images"')
  })
})

it('opens an agent-specific draft without agent selection or group chat controls', () => {
  const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: '代码审查', description: '检查代码并提出建议', agent: 'codex', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
  const rpc = useCore.getState().rpc
  if (!rpc) throw new Error('missing test connection')
  useCore.setState({ rpc: { ...rpc, features: [...rpc.features, 'discussions'] }, conversationDraftIssue: null, draftProfileId: profile.id, agentProfiles: { [profile.id]: profile } })
  const html = renderToStaticMarkup(createElement(ConversationDraft))
  expect(html).toContain('代码审查</h2>')
  expect(html).toContain('检查代码并提出建议')
  expect(html).toContain('agent-avatar')
  expect(html).not.toContain('role="radiogroup"')
  expect(html).not.toContain('chat-draft-invite')
  expect(html).not.toContain('chat-draft-agent"')

  useCore.setState({ draftProfileId: null })
  const ordinary = renderToStaticMarkup(createElement(ConversationDraft))
  expect(ordinary).toContain('aria-label="agent"')
  expect(ordinary).toContain('chat-draft-mode')
  expect(ordinary).toContain('chat-draft-invite')
})

it.each(['archived', 'channels', 'agent-changed', 'deleted'] as const)('degrades a reused draft when its profile is %s', (change) => {
  const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: '代码审查', agent: 'codex', archivedAt: null, createdAt: 1, updatedAt: 1 })
  const rpc = useCore.getState().rpc
  if (!rpc) throw new Error('missing test connection')
  useCore.setState({
    rpc: { ...rpc, features: [...rpc.features, 'chat-options'] }, conversationDraftIssue: null, draftProfileId: profile.id,
    agentProfiles: change === 'deleted' ? {} : { [profile.id]: { ...profile,
      ...(change === 'archived' ? { archivedAt: 2 } : {}),
      ...(change === 'channels' ? { audience: 'channels' as const } : {}),
      ...(change === 'agent-changed' ? { agent: 'claude' as const } : {})
    } },
    conversationDraftFrom: { key: 'copied', title: 'Original', configuration: { agent: 'codex', projectPaths: [], permissionMode: 'plan', model: 'gpt-6', effort: 'high', profileId: profile.id } }
  })
  const html = renderToStaticMarkup(createElement(ConversationDraft))
  expect(html).not.toContain('代码审查</h2>')
  expect(html).not.toContain('class="agent-avatar"')
  expect(html).toContain('role="radiogroup"')
  expect(html).toContain('aria-label="权限模式：规划"')
})

it.each([
  { provider: 'provider-b', model: 'model-b', effort: 'low', expectedModel: 'model-b', expectedEffort: 'low' },
  { provider: 'provider-b', model: 'model-b', effort: null, expectedModel: 'model-b', expectedEffort: undefined },
  { provider: 'provider-b', model: null, effort: null, expectedModel: undefined, expectedEffort: undefined },
  { provider: 'provider-a', model: 'profile-default', effort: 'low', expectedModel: 'model-a', expectedEffort: 'high' }
])('scopes reused draft picks to $provider with model $model and effort $effort', ({ provider, model, effort, expectedModel, expectedEffort }) => {
  const profile = AgentProfile.parse({
    id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex', modelProvider: provider,
    model, effort, archivedAt: null, createdAt: 1, updatedAt: 1
  })
  const initial: ConversationConfiguration = {
    agent: 'codex', projectPaths: [], modelProvider: 'provider-a', model: 'model-a', effort: 'high', permissionMode: 'plan', profileId: profile.id
  }
  expect(initialDraftPicks(initial, profile, null, provider)).toEqual({
    [`codex|${provider}`]: { model: expectedModel, effort: expectedEffort }
  })
})

it('resolves a changed profile provider without reusing the previous provider picks', () => {
  const profile = AgentProfile.parse({
    id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex',
    modelProvider: 'provider-a', model: 'model-a', effort: 'high', archivedAt: null, createdAt: 1, updatedAt: 1
  })
  const picks = initialDraftPicks(undefined, profile, null, 'provider-a')
  const updatedProfile = { ...profile, modelProvider: 'provider-b', model: 'model-b', effort: 'low' }
  expect(resolveDraftModel(picks, 'codex', 'provider-b', updatedProfile, undefined, undefined)).toEqual({
    pick: { model: 'model-b', effort: 'low' }, selectedModel: 'model-b', modelId: 'model-b'
  })
})

it('falls back to the catalog default when a picked model is absent from the loaded catalog', () => {
  const picks = { 'codex|provider-b': { model: 'model-a', effort: 'high' } }
  const catalog: ChatCatalog = { models: [
    { id: 'model-b', label: 'Model B', description: null, efforts: ['low'], isDefault: true }
  ] }
  expect(resolveDraftModel(picks, 'codex', 'provider-b', null, undefined, catalog)).toEqual({
    pick: { model: 'model-a', effort: 'high' }, selectedModel: null, modelId: 'model-b'
  })
})
