import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { Discussion, DiscussionPreset, createRpcClient, type RpcConnection } from '@antumi/protocol'
import { openConversationDraft, openDiscussionDraftPreset, useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { applyPresetChoiceToDraft, DiscussionDraft } from './DiscussionDraft'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  const create = <T>(initializer?: StateCreator<T>) => {
    const wrap = (init: StateCreator<T>) => {
      const store = zustand.create(init)
      return Object.assign((selector?: (state: T) => unknown) => selector ? selector(store.getState()) : store.getState(), store)
    }
    return initializer ? wrap(initializer) : wrap
  }
  return { ...zustand, create }
})

const id = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const preset = DiscussionPreset.parse({
  id: id(1),
  name: '代码深度评审',
  description: '覆盖安全与架构',
  members: [
    { agent: 'claude', model: 'claude-sonnet', effort: 'high', name: 'Security', role: 'Check security boundaries' },
    { agent: 'codex', model: 'gpt-5', effort: 'medium', name: 'Architect', role: 'Check design quality' }
  ],
  chair: 1,
  format: 'review',
  maxRounds: 4,
  anonymous: true,
  requirements: 'Focus on regressions and edge cases.',
  createdAt: 1,
  updatedAt: 2
})

const send = vi.fn()
const connection = (features: readonly string[]): RpcConnection => ({ ...createRpcClient(send), features, close() {}, closed: Promise.resolve() })

beforeEach(() => {
  send.mockClear()
  useCore.setState({
    ...useCore.getInitialState(),
    connection: 'connected',
    rpc: connection(['discussion-formats', 'discussion-requirements', 'discussion-model-providers', 'discussion-presets']),
    discussionPresets: [preset]
  }, true)
  usePreferences.setState(DEFAULT_PREFERENCES, true)
  setLocale('zh-CN')
})

describe('DiscussionDraft preset selection and prefill', () => {
  it('shows saved preset selector and manage link when supported, and prefills members/format without touching saved presets or topic/projects', () => {
    useCore.setState({
      conversationDraftCarry: { text: '检查这次 PR 的状态迁移', projects: ['/repo/antumi'], agent: null, model: null },
      conversationDraftProjects: { paths: ['/repo/antumi'] }
    })

    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset }))
    expect(html).toContain('群聊配置')
    expect(html).toContain('管理配置')
    expect(html).toContain(`已按「${preset.name}」预填成员、讨论方式与规则`)
    expect(html).toContain('不会改动已保存的配置')
    expect(html).toContain('代码深度评审')
    expect(html).toContain('Security')
    expect(html).toContain('Check security boundaries')
    expect(html).toContain('Architect')
    expect(html).toContain('最多修订 4 次 · 匿名互评 · 自定义讨论要求')
    expect(html).toContain('检查这次 PR 的状态迁移')
    expect(html).toContain('antumi')
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps blank/history draft flow intact and hides preset controls when core lacks discussion-presets', () => {
    const history = Discussion.parse({
      id: id(2),
      title: '历史评审',
      topic: '旧议题',
      projectPaths: ['/repo/legacy'],
      members: [
        { id: id(21), agent: 'claude', model: null, effort: null, conversationId: id(31), name: 'A', role: 'Role A' },
        { id: id(22), agent: 'codex', model: null, effort: null, conversationId: id(32), name: 'B', role: 'Role B' }
      ],
      chairId: id(21),
      format: 'roundtable',
      maxRounds: 2,
      anonymous: false,
      state: 'done',
      step: null,
      round: 2,
      lastRound: 2,
      pinnedAt: null,
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1
    })

    useCore.setState({ rpc: connection(['discussion-formats']), discussionPresets: [preset] })
    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: history, preset }))
    expect(html).not.toContain('管理配置')
    expect(html).not.toContain(`已按「${preset.name}」`)
    expect(html).toContain('沿用群聊「历史评审」的成员、项目和设置')
  })

  it('starts fresh without leaking projects from an earlier draft when opened via openDiscussionDraftPreset', () => {
    openConversationDraft(['/repo/leaked-project'])
    expect(useCore.getState().conversationDraftProjects).toEqual({ paths: ['/repo/leaked-project'] })

    openDiscussionDraftPreset(preset)
    const launched = useCore.getState().discussionDraftPreset?.preset ?? null
    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset: launched }))
    expect(html).toContain(preset.name)
    expect(html).not.toContain('leaked-project')
  })

  it('preserves user topic and projectPaths when switching presets within the same draft', () => {
    const secondPreset = DiscussionPreset.parse({
      id: id(3),
      name: '快速研究小组',
      description: '多模型研究',
      members: [
        { agent: 'claude', name: 'Reviewer', role: 'Lead review' },
        { agent: 'codex', name: 'reviewer', role: 'Second check' }
      ],
      chair: 0,
      format: 'research',
      maxRounds: 1,
      anonymous: false,
      requirements: 'Summarize evidence.',
      createdAt: 3,
      updatedAt: 4
    })

    const initial = {
      topic: '检查数据库迁移兼容性',
      projectPaths: ['/repo/core', '/repo/desktop'],
      appliedPreset: preset,
      choice: 'review' as const,
      members: preset.members.map((member, index) => ({
        key: `m-${index}`,
        agent: member.agent,
        model: member.model,
        effort: member.effort,
        name: member.name,
        role: member.role
      })),
      chair: 1,
      roundsPicked: 4,
      anonymous: true,
      requirements: preset.requirements
    }

    const switched = applyPresetChoiceToDraft(
      initial,
      secondPreset.id,
      [preset, secondPreset],
      'roundtable',
      ['roundtable', 'review', 'research']
    )
    expect(switched.nextShownFormat).toBe('research')
    expect(switched.next.topic).toBe(initial.topic)
    expect(switched.next.projectPaths).toEqual(initial.projectPaths)
    expect(switched.next.appliedPreset?.id).toBe(secondPreset.id)
    expect(switched.next.choice).toBe('research')
    expect(switched.next.members.map((member) => member.name)).toEqual(['Reviewer', 'reviewer'])
    expect(switched.next.chair).toBe(0)
    expect(switched.next.anonymous).toBe(false)
    expect(switched.next.requirements).toBe('Summarize evidence.')

    const cleared = applyPresetChoiceToDraft(
      switched.next,
      '',
      [preset, secondPreset],
      'roundtable',
      ['roundtable', 'review', 'research']
    )
    expect(cleared.next.appliedPreset).toBeNull()
    expect(cleared.next.topic).toBe(initial.topic)
    expect(cleared.next.projectPaths).toEqual(initial.projectPaths)
    expect(cleared.next.members.map((member) => member.name)).toEqual(['Reviewer', 'reviewer'])
  })

  it('reapplies a preset with Reviewer and reviewer without flagging a name clash', () => {
    const casedPreset = DiscussionPreset.parse({
      id: id(4),
      name: 'Case Sensitive Reapply',
      members: [
        { agent: 'claude', name: 'Reviewer', role: 'Lead' },
        { agent: 'codex', name: 'reviewer', role: 'Peer' }
      ],
      chair: 1,
      anonymous: true,
      createdAt: 5,
      updatedAt: 6
    })
    useCore.setState({ discussionPresets: [casedPreset] })
    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset: casedPreset }))
    expect(html).toContain('value="Reviewer"')
    expect(html).toContain('value="reviewer"')
    expect(html).not.toContain('discussion-draft-error')
  })

  it('preserves duplicate names on prefill and blocks starting with the conflict', () => {
    const sameNamePreset: DiscussionPreset = {
      ...preset,
      members: preset.members.map((member) => ({ ...member, name: 'Reviewer' }))
    }
    useCore.setState({
      discussionPresets: [sameNamePreset],
      conversationDraftCarry: { text: 'Review the migration', projects: ['/repo/antumi'], agent: null, model: null }
    })

    const html = renderToStaticMarkup(createElement(DiscussionDraft, { from: null, preset: sameNamePreset }))
    expect(html.match(/value="Reviewer"/g)).toHaveLength(2)
    expect(html).toContain('有两个成员都叫「Reviewer」')
    expect(html).toMatch(/class="button primary discussion-draft-start"[^>]* disabled=""/)
  })
})
