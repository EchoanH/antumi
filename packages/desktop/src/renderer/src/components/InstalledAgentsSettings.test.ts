import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, initialAgentCliStatus, ModelProvider, type AgentCliStatus, type AgentKind, type Environment, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { setLocale } from '../i18n'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { clearDraftModelChoice, InstalledAgentsSettings } from './InstalledAgentsSettings'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

const check = (tool: AgentKind): Environment => ({ checks: [{ tool, status: 'ok', signedIn: null, version: '1.0.0', path: `/bin/${tool}` }], checkedAt: 0, searchPath: [] })
const render = () => renderToStaticMarkup(createElement(InstalledAgentsSettings))
const send = vi.fn()
const connection = (features: readonly string[]): RpcConnection => ({ ...createRpcClient(send), features, close() {}, closed: Promise.resolve() })

beforeEach(() => {
  send.mockClear()
  const rpc = connection(['chat-catalog-refresh'])
  useCore.setState({ ...useCore.getInitialState(), connection: 'connected', environment: check('dsh'), rpc }, true)
  usePreferences.setState(DEFAULT_PREFERENCES, true)
  setLocale('zh-CN')
})

describe('InstalledAgentsSettings', () => {
  it('shows the custom-folder instructions only for ZCode missing on a Windows backend', () => {
    const environment: Environment = { ...check('zcode'), checks: [{ tool: 'zcode', status: 'missing', signedIn: null, version: null, path: null }] }
    const rpc = connection([])
    useCore.setState({ environment, rpc: { ...rpc, home: { path: 'C:\\Users\\me', windows: true } } })
    expect(render()).toContain('ZCode 已装在其他目录？')
    expect(render()).toContain('mklink /J')

    useCore.setState({ rpc: { ...rpc, home: { path: '/home/me', windows: false } } })
    expect(render()).not.toContain('mklink /J')

    useCore.setState({ environment: check('zcode'), rpc: { ...rpc, home: { path: 'C:\\Users\\me', windows: true } } })
    expect(render()).not.toContain('mklink /J')
  })

  it('offers an explicit model check without labelling unverified DSH as signed out', () => {
    const html = render()
    expect(html).toContain('已安装 · 本机模型未验证')
    expect(html).toContain('验证本机模型')
    expect(html).not.toContain('尚未确认登录状态')
    expect(html).not.toContain('登录：')
    expect(send).not.toHaveBeenCalled()
  })

  it('does not offer the catalog check for a disabled agent', () => {
    usePreferences.setState({ disabledAgents: ['dsh'] })
    expect(render()).not.toContain('验证本机模型')
  })

  it('offers a model-picker fallback when the core cannot refresh catalogs', () => {
    useCore.setState({ rpc: connection([]) })
    const html = render()
    expect(html).toContain('已安装 · 本机模型未验证')
    expect(html).toContain('沿用本机配置')
    expect(html).toContain('检查 DeepSeek Harness 的模型设置')
    expect(html).not.toContain('验证本机模型')
  })

  it('keeps the native check available alongside an Antumi provider', () => {
    const provider = ModelProvider.parse({ id: 'example', name: 'Example', preset: 'custom', anthropic: null,
      openai: { responsesUrl: 'https://example.com/v1', chatUrl: null },
      models: [{ id: 'model', label: null, contextWindow: null, maxOutput: null, efforts: [] }],
      defaultModel: 'model', smallModel: 'model', agents: ['dsh'], hasKey: true, revision: 1, createdAt: 0, updatedAt: 0 })
    useCore.setState({ modelProviders: [provider] })
    const html = render()
    expect(html).toContain('验证本机模型')
    expect(html).not.toContain('已安装 · 本机模型未验证')
  })

  it('offers a release Antumi was not checked with, naming the way back', () => {
    const status = (compatibility: AgentCliStatus['compatibility']): AgentCliStatus => ({ ...initialAgentCliStatus('dsh'), currentVersion: '1.0.0', latestVersion: '1.1.0',
      path: '/bin/dsh', channel: 'npm', availability: 'available', canUpgrade: true, checkedAt: 1, compatibility })
    useCore.setState({ rpc: connection(['agent-cli-maintenance']), agentCli: { dsh: status({ checkedVersion: '1.0.0', newer: 'latest', rollbackCommand: 'npm install -g dsh@1.0.0' }) } })
    const html = render()
    expect(html).toContain('可更新至 1.1.0')
    expect(html).toContain('Antumi 验证到 1.0.0，还没验证过 1.1.0。')
    expect(html).toContain('npm install -g dsh@1.0.0')
    expect(html).toContain('>升级<')
    useCore.setState({ agentCli: { dsh: status({ checkedVersion: '0.9.0', newer: 'current', rollbackCommand: null }) } })
    expect(render()).toContain('这个版本比 Antumi 验证过的 0.9.0 新。用不了时可以退回 0.9.0。')
    useCore.setState({ agentCli: { dsh: status(null) } })
    expect(render()).not.toContain('验证过')
  })

  it('shows the terminal command beside an update Antumi cannot run, once, with no upgrade button', () => {
    const command = 'brew unlink opencode && brew install anomalyco/tap/opencode-v2'
    useCore.setState({ environment: check('opencode'), rpc: connection(['agent-cli-maintenance']), agentCli: { opencode: { ...initialAgentCliStatus('opencode'), currentVersion: '1.19.5', latestVersion: '2.4.4',
      path: '/opt/homebrew/bin/opencode', channel: 'homebrew', availability: 'available', canUpgrade: false, checkedAt: 1, upgradeCommand: command } } })
    const html = render()
    expect(html).toContain('可更新至 2.4.4')
    expect(html).toContain('当前无法在 Antumi 内升级，可在终端运行：')
    expect(html.split(command.replace(/&/g, '&amp;')).length - 1).toBe(1)
    expect(html).not.toContain('>升级<')
  })

  it('keeps the account guidance for other agents', () => {
    useCore.setState({ environment: check('codex') })
    expect(render()).toContain('尚未确认登录状态')
    expect(render()).not.toContain('验证本机模型')
  })

  it('shows a backend switch hint only when no backend was explicitly chosen and a newer backend is installed', () => {
    const antigravityEnv = (active: string, available: string[]): Environment => ({
      checks: [{ tool: 'antigravity', status: 'ok', signedIn: true, version: active === 'managed-acp' ? '1.4.1' : '1.5.15', path: '/bin/agy', runtime: { active, available } }],
      checkedAt: 0,
      searchPath: []
    })
    const withBackends = (agentBackends: Record<string, string>) => ({
      ...useCore.getState().chatSettings,
      version: 1,
      agentBackends
    }) as ReturnType<typeof useCore.getState>['chatSettings']

    useCore.setState({
      environment: antigravityEnv('managed-acp', ['agy-cli', 'managed-acp']),
      chatSettings: withBackends({})
    })
    const html = render()
    expect(html).toContain('检测到本机已安装 agy 原生 ACP，可在上方切换')

    // Users who explicitly picked standalone ACP Server should not keep seeing the hint.
    useCore.setState({ chatSettings: withBackends({ antigravity: 'managed-acp' }) })
    expect(render()).not.toContain('检测到本机已安装 agy 原生 ACP')

    useCore.setState({ environment: antigravityEnv('agy-cli', ['agy-cli', 'managed-acp']), chatSettings: withBackends({}) })
    expect(render()).not.toContain('检测到本机已安装 agy 原生 ACP')

    useCore.setState({ environment: antigravityEnv('managed-acp', ['managed-acp']), chatSettings: withBackends({}) })
    expect(render()).not.toContain('检测到本机已安装 agy 原生 ACP')
  })

  it('hides the default model control on older cores and reflects follow-default vs override when supported', () => {
    useCore.setState({
      environment: check('codex'),
      chatSettings: { promptSuggestions: true }
    })
    expect(render()).not.toContain('默认模型')

    useCore.setState({
      chatSettings: { promptSuggestions: true, agentDefaultModels: {} }
    })
    const followHtml = render()
    expect(followHtml).toContain('默认模型')
    expect(followHtml).toContain('未单独指定时，使用该工具自身的默认模型。')

    useCore.setState({
      chatSettings: { promptSuggestions: true, agentDefaultModels: { codex: { model: 'gpt-6.3-astra', effort: 'high' } } }
    })
    const overrideHtml = render()
    expect(overrideHtml).toContain('gpt-6.3-astra')
    expect(overrideHtml).toContain('高')
    expect(overrideHtml).toContain('仅在 Antumi 内对新对话、委派和任务生效，不修改该工具的本地配置。')
  })

  it('clears stale draftChoices model/effort while preserving remembered permission mode and other agents', () => {
    usePreferences.setState({
      ...DEFAULT_PREFERENCES,
      draftChoices: {
        codex: { mode: 'plan', model: 'gpt-6.3-astra', effort: 'high' },
        claude: { model: 'opus', effort: 'low' }
      }
    })
    clearDraftModelChoice('codex')
    expect(usePreferences.getState().draftChoices).toEqual({
      codex: { mode: 'plan' },
      claude: { model: 'opus', effort: 'low' }
    })
    clearDraftModelChoice('claude')
    expect(usePreferences.getState().draftChoices).toEqual({
      codex: { mode: 'plan' }
    })
  })
})
