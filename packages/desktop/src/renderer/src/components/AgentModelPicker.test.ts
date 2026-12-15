import { isValidElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatCatalog } from '@antumi/protocol'
import { agentDefaultModelChoice, resolveEffectiveModelChoice, resolveModel, type ModelChoice } from '../agent-models'
import { setLocale } from '../i18n'
import { AgentModelPicker } from './AgentModelPicker'
import { ChatModelPicker } from './ChatPicker'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

const catalog: ChatCatalog = { models: [
  { id: 'flash', label: 'Antigravity Flash', description: null, efforts: ['low', 'medium', 'high'], isDefault: true },
  { id: 'neon', label: 'Antigravity Neon', description: null, efforts: ['low', 'medium', 'high', 'xhigh'], isDefault: false },
  { id: 'none', label: 'Antigravity None', description: null, efforts: [], isDefault: false }
] }

function picker(choice: ModelChoice, onChange: (next: ModelChoice) => void, options?: Pick<ComponentProps<typeof AgentModelPicker>, 'catalog' | 'defaultSelection'>) {
  const element = AgentModelPicker({ catalog, choice, onChange, ...options })
  if (!isValidElement<ComponentProps<typeof ChatModelPicker>>(element) || element.type !== ChatModelPicker) throw new Error('expected a model picker')
  return element
}

describe('Antigravity model choices', () => {
  beforeEach(() => { setLocale('zh-CN') })
  it('resolves efforts against the selected model while retaining the server default', () => {
    expect(resolveModel(catalog, { effort: 'high' })).toMatchObject({ model: catalog.models[0], effort: 'high' })
    expect(resolveModel(catalog, { model: 'neon', effort: 'xhigh' })).toMatchObject({ defaultModel: catalog.models[0], modelId: 'neon', efforts: ['low', 'medium', 'high', 'xhigh'], effort: 'xhigh' })
    expect(resolveModel(catalog, { effort: 'xhigh' }).effort).toBeUndefined()
    expect(resolveModel(catalog, { model: 'none', effort: 'high' }).effort).toBeUndefined()
  })

  it('renders each selected model and passes all of its reasoning levels to the picker', () => {
    for (const model of catalog.models) {
      const element = picker({ model: model.id, effort: model.efforts.at(-1) }, () => {})
      expect(renderToStaticMarkup(element)).toContain(model.label)
      expect(element.props.models.find((entry) => entry.value === model.id)?.efforts?.map((entry) => entry.value)).toEqual(model.efforts)
      expect(element.props.effort).toBe(model.efforts.at(-1) ?? null)
    }
  })

  it('preserves compatible efforts, clears incompatible ones and saves an effort with its model', () => {
    const changed = vi.fn<(next: ModelChoice) => void>()
    picker({ effort: 'high' }, changed).props.onModel('neon')
    expect(changed).toHaveBeenLastCalledWith({ model: 'neon', effort: 'high' })
    picker({ model: 'neon', effort: 'xhigh' }, changed).props.onModel('flash')
    expect(changed).toHaveBeenLastCalledWith({ model: 'flash' })
    picker({ model: 'neon', effort: 'high' }, changed).props.onModel('none')
    expect(changed).toHaveBeenLastCalledWith({ model: 'none' })
    picker({ model: 'neon' }, changed).props.onEffort('xhigh')
    expect(changed).toHaveBeenLastCalledWith({ model: 'neon', effort: 'xhigh' })
    picker({}, changed).props.onEffort('high')
    expect(changed).toHaveBeenLastCalledWith({ effort: 'high' })
  })

  it('shows a saved model the catalog no longer lists, so picking the default changes it', () => {
    const changed = vi.fn<(next: ModelChoice) => void>()
    const element = picker({ model: 'haiku', effort: 'medium' }, changed)
    expect(element.props.model).toBe('haiku')
    expect(element.props.effort).toBe('medium')
    expect(element.props.models[0]).toMatchObject({ value: 'haiku', label: 'haiku', efforts: [{ value: 'medium' }] })
    expect(renderToStaticMarkup(element)).toContain('haiku')
    element.props.onModel('flash')
    expect(changed).toHaveBeenLastCalledWith({ model: 'flash', effort: 'medium' })
    element.props.onEffort('medium')
    expect(changed).toHaveBeenLastCalledWith({ model: 'haiku', effort: 'medium' })
    expect(picker({ model: 'flash' }, changed).props.models.map((each) => each.value)).toEqual(['flash', 'neon', 'none'])
  })

  it('renders a restrained manual refresh button only when enabled', () => {
    const onRefresh = vi.fn()
    const plain = AgentModelPicker({ catalog, choice: { model: 'flash' }, onChange: () => {} })
    if (!isValidElement<ComponentProps<typeof ChatModelPicker>>(plain) || plain.type !== ChatModelPicker) throw new Error('expected bare ChatModelPicker without refresh')

    const withRefresh = AgentModelPicker({ catalog, choice: { model: 'flash' }, onChange: () => {}, size: 'field', onRefresh })
    const html = renderToStaticMarkup(withRefresh)
    expect(html).toContain('agent-model-picker-row')
    expect(html).toContain('aria-label="刷新模型列表"')
    expect(html).not.toContain('aria-busy="true"')

    setLocale('en')
    expect(renderToStaticMarkup(AgentModelPicker({ catalog, choice: { model: 'flash' }, onChange: () => {}, onRefresh }))).toContain('aria-label="Refresh models"')
    setLocale('zh-CN')

    const disabledHtml = renderToStaticMarkup(AgentModelPicker({ catalog, choice: { model: 'flash' }, onChange: () => {}, disabled: true, onRefresh }))
    expect(disabledHtml).not.toContain('agent-model-picker-row')
    expect(disabledHtml).not.toContain('刷新模型列表')

    // When catalog is empty/null, the picker stays disabled while the refresh button remains clickable,
    // and refreshing shows loading state with aria-busy.
    const emptyHtml = renderToStaticMarkup(AgentModelPicker({ catalog: null, choice: {}, onChange: () => {}, size: 'field', onRefresh }))
    expect(emptyHtml).toContain('agent-model-picker-row')
    expect(emptyHtml).toContain('Agent 默认模型')
    expect(emptyHtml).toContain('aria-label="刷新模型列表"')

    const refreshingEmptyHtml = renderToStaticMarkup(AgentModelPicker({ catalog: null, choice: {}, onChange: () => {}, size: 'field', onRefresh, refreshing: true }))
    expect(refreshingEmptyHtml).toContain('正在读取模型…')
    expect(refreshingEmptyHtml).toContain('aria-busy="true"')
    expect(refreshingEmptyHtml).toContain('aria-label="正在刷新模型列表…"')

    const failedHtml = renderToStaticMarkup(AgentModelPicker({ catalog, choice: { model: 'flash' }, onChange: () => {}, size: 'field', onRefresh, refreshFailed: true }))
    expect(failedHtml).toContain('aria-label="没能刷新模型列表，点击重试"')
    expect(failedHtml).toContain('data-tone="warning"')
    expect(renderToStaticMarkup(AgentModelPicker({ catalog, choice: { model: 'flash' }, onChange: () => {}, onRefresh, refreshFailed: true, refreshing: true }))).not.toContain('data-tone="warning"')
  })

  it('offers the default back: nothing picked leaves the default checked and naming what runs', () => {
    const element = picker({}, () => {})
    expect(element.props.model).toBeNull()
    expect(element.props.resolvedModel).toBe('flash')
    expect(element.props.defaultChoice).toMatchObject({ description: catalog.models.find((each) => each.isDefault)?.label })
    expect(renderToStaticMarkup(element)).toContain('Antigravity Flash')
  })

  it('clears the picked model and effort when the default is chosen', () => {
    const changed = vi.fn<(next: ModelChoice) => void>()
    const element = picker({ model: 'neon', effort: 'high' }, changed)
    expect(element.props.model).toBe('neon')
    expect(element.props.resolvedModel).toBe('neon')
    element.props.onDefault?.()
    expect(changed).toHaveBeenCalledWith({})
  })

  it('shows the saved agent model and effort as the task default', () => {
    const changed = vi.fn<(next: ModelChoice) => void>()
    const options = { catalog, defaultSelection: { model: 'neon', effort: 'xhigh' } }
    expect(picker({}, changed, options).props).toMatchObject({
      model: null, resolvedModel: 'neon', effort: 'xhigh',
      defaultChoice: { description: 'Antigravity Neon' }
    })
    const overriding = picker({ model: 'flash' }, changed, options)
    expect(overriding.props).toMatchObject({
      model: 'flash', resolvedModel: 'flash', effort: null,
      defaultChoice: { description: 'Antigravity Neon' }
    })
    overriding.props.onDefault?.()
    expect(changed).toHaveBeenCalledWith({})
  })

  it('keeps inherited defaults out of explicit choices when changing only effort or picking a model', () => {
    const changed = vi.fn<(next: ModelChoice) => void>()
    const options = { catalog, defaultSelection: { model: 'neon', effort: 'xhigh' } }
    picker({}, changed, options).props.onEffort('low')
    expect(changed).toHaveBeenLastCalledWith({ effort: 'low' })
    picker({}, changed, options).props.onModel('flash')
    expect(changed).toHaveBeenLastCalledWith({ model: 'flash' })
  })

  it.each([undefined, null, { models: [] }])('can clear a saved choice without a model list (%j)', (catalog) => {
    const changed = vi.fn<(next: ModelChoice) => void>()
    const saved = picker({ model: 'neon', effort: 'xhigh' }, changed, { catalog })
    expect(saved.props).toMatchObject({ disabled: false, model: 'neon', resolvedModel: 'neon', effort: 'xhigh' })
    saved.props.onDefault?.()
    picker({ effort: 'xhigh' }, changed, { catalog }).props.onDefault?.()
    expect(changed.mock.calls).toEqual([[{}], [{}]])
  })

  it('names an inherited model even when no catalog is available', () => {
    const inherited = picker({}, () => {}, { catalog: null, defaultSelection: { model: 'neon', effort: 'xhigh' } })
    expect(inherited.props).toMatchObject({ disabled: true, model: null, resolvedModel: 'neon', effort: 'xhigh' })
    expect(renderToStaticMarkup(inherited)).toContain('neon')
  })

  it('resolves installed agent default models on own account only and merges explicit overrides like core', () => {
    const defaults = { claude: { model: 'sonnet', effort: 'high' } }
    expect(agentDefaultModelChoice('claude', null, defaults)).toEqual({ model: 'sonnet', effort: 'high' })
    expect(agentDefaultModelChoice('claude', 'provider-1', defaults)).toBeUndefined()
    expect(agentDefaultModelChoice('codex', null, defaults)).toBeUndefined()
    expect(agentDefaultModelChoice(null, null, defaults)).toBeUndefined()

    const fallback = { model: 'sonnet', effort: 'high' }
    expect(resolveEffectiveModelChoice({}, fallback)).toEqual({ model: 'sonnet', effort: 'high' })
    expect(resolveEffectiveModelChoice({ model: 'haiku' }, fallback)).toEqual({ model: 'haiku' })
    expect(resolveEffectiveModelChoice({ effort: 'low' }, fallback)).toEqual({ model: 'sonnet', effort: 'low' })
    expect(resolveEffectiveModelChoice({ effort: 'low' }, undefined)).toEqual({ effort: 'low' })
  })

  it('uses the external default only when an authoritative catalog omits the configured default', () => {
    const defaults = { antigravity: { model: 'retired', effort: 'high' } }
    const now = Date.now()
    const authoritative = { ...catalog, source: 'probe' as const, complete: true, observedAt: now }
    expect(agentDefaultModelChoice('antigravity', null, defaults, authoritative)).toBeUndefined()
    expect(agentDefaultModelChoice('antigravity', 'provider', defaults, authoritative)).toBeUndefined()
    // Live-but-incomplete, stale, stage-reused, cached, unproven, empty, or null catalogs preserve the configured default.
    expect(agentDefaultModelChoice('antigravity', null, defaults, { ...catalog, source: 'probe', complete: false, observedAt: now })).toEqual(defaults.antigravity)
    expect(agentDefaultModelChoice('antigravity', null, defaults, { ...catalog, source: 'probe', complete: true, observedAt: now - 10 * 60_000 })).toEqual(defaults.antigravity)
    expect(agentDefaultModelChoice('antigravity', null, defaults, { ...catalog, source: 'stage', complete: false, observedAt: now })).toEqual(defaults.antigravity)
    expect(agentDefaultModelChoice('antigravity', null, defaults, { ...catalog, source: 'cache', complete: false, observedAt: now })).toEqual(defaults.antigravity)
    expect(agentDefaultModelChoice('antigravity', null, defaults, catalog)).toEqual(defaults.antigravity)
    expect(agentDefaultModelChoice('antigravity', null, defaults, null)).toEqual(defaults.antigravity)
    expect(agentDefaultModelChoice('antigravity', null, defaults, { models: [] })).toEqual(defaults.antigravity)
    const visible = picker({}, () => {}, { catalog: authoritative, defaultSelection: agentDefaultModelChoice('antigravity', null, defaults, authoritative) })
    expect(visible.props.resolvedModel).toBe('flash')
    expect(visible.props.effort).toBeNull()
    const preserved = picker({}, () => {}, { catalog: { ...catalog, source: 'stage', complete: false, observedAt: now }, defaultSelection: agentDefaultModelChoice('antigravity', null, defaults, { ...catalog, source: 'stage', complete: false, observedAt: now }) })
    expect(preserved.props.resolvedModel).toBe('retired')
    expect(preserved.props.effort).toBe('high')
  })
})
