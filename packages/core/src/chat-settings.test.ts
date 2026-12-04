import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_KINDS, AgentProxySettings, DEFAULT_AGENT_PROXY_SETTINGS, ChatSettings, knowledgeBaseKind } from '@antumi/protocol'
import { ChatSettingsStore } from './chat-settings'
import { Rejection } from './rejection'

const defaultConcurrency = Object.fromEntries(AGENT_KINDS.map((kind) => [kind, 6]))

describe('ChatSettingsStore', () => {
  let root: string
  let file: string
  let changes: ChatSettings[]

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-chat-settings-'))
    file = path.join(root, 'chat-settings.json')
    changes = []
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('suggests the next message and lets scheduled runs edit, unless the user changed that, and keeps it', async () => {
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    expect(await store.load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'acceptEdits', defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, userBrowser: true, readHistory: true, userTodos: true, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, agentBackends: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS })

    await store.update({ promptSuggestions: false })
    await store.update({ unattendedMode: 'bypass' })
    expect(changes).toEqual([
      { promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'acceptEdits', defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, userBrowser: true, readHistory: true, userTodos: true, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, agentBackends: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS },
      { promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, userBrowser: true, readHistory: true, userTodos: true, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, agentBackends: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS }
    ])

    const reopened = new ChatSettingsStore(file, () => {})
    expect(await reopened.load()).toEqual({ promptSuggestions: false, titleNaming: 'first', titleModels: {}, unattendedMode: 'bypass', defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, userBrowser: true, readHistory: true, userTodos: true, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, agentBackends: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS })
  })

  it('lets a new install\'s scheduled runs allow everything, and keeps what an older one had, file or not', async () => {
    expect(await new ChatSettingsStore(file, () => {}).load(true)).toMatchObject({ unattendedMode: 'bypass', agentBackends: { antigravity: 'auto' } })
    // Saved at once: a later start, no longer fresh, keeps it.
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ unattendedMode: 'bypass', agentBackends: { antigravity: 'auto' } })
    rmSync(file)
    expect((await new ChatSettingsStore(file, () => {}).load()).unattendedMode).toBe('acceptEdits')
    writeFileSync(file, JSON.stringify({ version: 1, unattendedMode: 'acceptEdits' }))
    expect((await new ChatSettingsStore(file, () => {}).load(true)).unattendedMode).toBe('acceptEdits')
  })

  it('falls back to the default for a file it cannot read', async () => {
    writeFileSync(file, '{"promptSuggestions": "nope", "unattendedMode": "yolo", "defaultPermissionMode": "everything", "projectColors": {"/a": "nope"}}')
    expect(await new ChatSettingsStore(file, () => {}).load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'acceptEdits', defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, userBrowser: true, readHistory: true, userTodos: true, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, agentBackends: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS })
    writeFileSync(file, 'not json')
    expect(await new ChatSettingsStore(file, () => {}).load()).toEqual({ promptSuggestions: true, titleNaming: 'first', titleModels: {}, unattendedMode: 'acceptEdits', defaultPermissionMode: null, maxConcurrentAgents: 20, agentConcurrency: defaultConcurrency, wireLog: false, userBrowser: true, readHistory: true, userTodos: true, knowledgeBase: null, autoArchiveDays: null, worktreeCleanDays: 7, worktreeRoot: null, resetAnnouncements: true, disabledAgents: [], pullRequestAutoAccept: false, projectColors: {}, agentBackends: {}, agentProxy: DEFAULT_AGENT_PROXY_SETTINGS })
  })

  it('defaults new conversation permission mode to null, persists a picked mode, and resets back to null', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).defaultPermissionMode).toBeNull()
    await store.update({ defaultPermissionMode: 'plan' })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).defaultPermissionMode).toBe('plan')
    await store.update({ defaultPermissionMode: 'bypass' })
    expect((await new ChatSettingsStore(file, () => {}).load()).defaultPermissionMode).toBe('bypass')
    await store.update({ defaultPermissionMode: null })
    expect((await new ChatSettingsStore(file, () => {}).load()).defaultPermissionMode).toBeNull()
    expect(() => ChatSettings.partial().parse({ defaultPermissionMode: 'yolo' })).toThrow()
  })

  it('persists normalized project colors, preserves them across unrelated updates, and clears removed entries', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).projectColors).toEqual({})
    await store.update({ projectColors: { '/work/antumi/': 'purple', 'C:\\work\\app\\': 'teal' } })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).projectColors).toEqual({ '/work/antumi': 'purple', 'C:/work/app': 'teal' })
    await store.update({ projectColors: { '/work/antumi': 'purple' } })
    expect((await new ChatSettingsStore(file, () => {}).load()).projectColors).toEqual({ '/work/antumi': 'purple' })
    await store.update({ projectColors: {} })
    expect((await new ChatSettingsStore(file, () => {}).load()).projectColors).toEqual({})
  })

  it('keeps per-agent limits when another agent changes, and rejects invalid limits', async () => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    await store.update({ agentConcurrency: { claude: 2 } })
    expect(store.current().agentConcurrency).toEqual({ ...defaultConcurrency, claude: 2 })
    await store.update({ maxConcurrentAgents: 3 })
    expect(store.current().maxConcurrentAgents).toBe(3)
    expect(() => ChatSettings.parse({ promptSuggestions: true, maxConcurrentAgents: 0 })).toThrow()
  })

  it('archives nothing on its own until the user picks a number of days, and turns it off again', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).autoArchiveDays).toBeNull()
    await store.update({ autoArchiveDays: 30 })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).autoArchiveDays).toBe(30)
    await store.update({ autoArchiveDays: null })
    expect(store.current().autoArchiveDays).toBeNull()
    expect(() => ChatSettings.parse({ promptSuggestions: true, autoArchiveDays: 0 })).toThrow()
  })

  it('cleans idle worktrees after a week until the user picks another span or turns it off', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).worktreeCleanDays).toBe(7)
    await store.update({ worktreeCleanDays: 1 })
    await store.update({ promptSuggestions: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).worktreeCleanDays).toBe(1)
    await store.update({ worktreeCleanDays: null })
    expect((await new ChatSettingsStore(file, () => {}).load()).worktreeCleanDays).toBeNull()
  })

  it('keeps a worktree root only once it is checked, and goes back to the default', async () => {
    const checked: string[] = []
    const store = new ChatSettingsStore(file, () => {}, async (picked) => {
      checked.push(picked)
      if (picked === '/bad') throw new Rejection('worktree-root-in-git', '/bad')
      return picked === '/default' ? null : picked
    })
    expect((await store.load()).worktreeRoot).toBeNull()
    await store.update({ worktreeRoot: '/data/worktrees' })
    await store.update({ promptSuggestions: false })
    expect(checked).toEqual(['/data/worktrees'])
    expect((await new ChatSettingsStore(file, () => {}).load()).worktreeRoot).toBe('/data/worktrees')
    await expect(store.update({ worktreeRoot: '/bad' })).rejects.toMatchObject({ reason: 'worktree-root-in-git' })
    expect(store.current().worktreeRoot).toBe('/data/worktrees')
    expect((await store.update({ worktreeRoot: '/default' })).worktreeRoot).toBeNull()
    await store.update({ worktreeRoot: '/data/worktrees' })
    expect((await store.update({ worktreeRoot: null })).worktreeRoot).toBeNull()
    // A core that checks nothing takes no pick; a hand-edited relative one reads as the default.
    await expect(new ChatSettingsStore(file, () => {}).update({ worktreeRoot: '/data' })).rejects.toMatchObject({ reason: 'worktree-root-unsupported' })
    writeFileSync(file, JSON.stringify({ version: 1, worktreeRoot: 'relative/dir' }))
    expect((await new ChatSettingsStore(file, () => {}).load()).worktreeRoot).toBeNull()
  })

  it('lets an agent drive the user\'s own browser until the user turns it off', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).userBrowser).toBe(true)
    await store.update({ userBrowser: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).userBrowser).toBe(false)
  })

  it('lets agents read the user\'s history until the user turns it off', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).readHistory).toBe(true)
    await store.update({ readHistory: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).readHistory).toBe(false)
  })

  it('has agents note down to-dos until the user turns it off', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).userTodos).toBe(true)
    await store.update({ userTodos: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).userTodos).toBe(false)
  })

  it('keeps no wire log until the user turns it on', async () => {
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).wireLog).toBe(false)
    await store.update({ wireLog: true })
    expect((await new ChatSettingsStore(file, () => {}).load()).wireLog).toBe(true)
  })

  it('defaults title naming to the first turn and persists the mode and lightweight models', async () => {
    const store = new ChatSettingsStore(file, (settings) => changes.push(settings))
    expect((await store.load()).titleNaming).toBe('first')
    for (const titleNaming of ['first', 'latest', 'off'] as const) {
      await store.update({ titleNaming, titleModels: { claude: 'haiku' } })
      expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ titleNaming, titleModels: { claude: 'haiku' } })
    }
    await store.update({ promptSuggestions: false })
    expect(store.current().titleModels).toEqual({ claude: 'haiku' })
    await store.update({ titleModels: {} })
    expect(store.current().titleModels).toEqual({})
    expect(() => ChatSettings.partial().parse({ titleNaming: 'sometimes' })).toThrow()
    writeFileSync(file, JSON.stringify({ titleNaming: 'invalid', promptSuggestions: false }))
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ titleNaming: 'first', promptSuggestions: false })
  })

  it('persists proxy settings privately and defaults legacy or invalid values', async () => {
    writeFileSync(file, JSON.stringify({ promptSuggestions: false }))
    const store = new ChatSettingsStore(file, () => {})
    expect((await store.load()).agentProxy).toEqual(DEFAULT_AGENT_PROXY_SETTINGS)
    const agentProxy = AgentProxySettings.parse({ mode: 'manual', manual: { url: 'http://user:secret@localhost:7897' }, agents: { codex: 'noProxy' } })
    await store.update({ agentProxy })
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect((await new ChatSettingsStore(file, () => {}).load()).agentProxy).toEqual(agentProxy)
    await expect(store.update({ agentProxy: { ...agentProxy, manual: { ...agentProxy.manual, url: 'ftp://host:80' } } })).rejects.toMatchObject({ reason: 'unsupported-protocol' })
    await expect(store.update({ agentProxy: { ...agentProxy, manual: { ...agentProxy.manual, url: 'bad' } } })).rejects.toMatchObject({ reason: 'invalid-proxy-url' })
    expect(store.current().agentProxy).toEqual(agentProxy)
    writeFileSync(file, JSON.stringify({ agentProxy: { mode: 'manual', manual: { url: 'bad' } }, promptSuggestions: false }))
    expect(await new ChatSettingsStore(file, () => {}).load()).toMatchObject({ agentProxy: DEFAULT_AGENT_PROXY_SETTINGS, promptSuggestions: false })
  })

  it('saves mode and manual-field switches despite dormant invalid URLs', async () => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    for (const agentProxy of [
      AgentProxySettings.parse({ mode: 'none', manual: { url: 'bad', httpProxy: 'ftp://host:21' } }),
      AgentProxySettings.parse({ mode: 'system', manual: { url: 'bad', allProxy: 'ftp://host:21' } }),
      AgentProxySettings.parse({ mode: 'manual', manual: { url: 'http://valid:80', httpProxy: 'bad', allProxy: 'ftp://host:21' } }),
      AgentProxySettings.parse({ mode: 'manual', manual: { advanced: true, url: 'bad', httpProxy: 'http://valid:80' } })
    ]) {
      await store.update({ agentProxy })
      expect((await new ChatSettingsStore(file, () => {}).load()).agentProxy).toEqual(agentProxy)
    }
  })

  it('loads the existing knowledge base as Obsidian', async () => {
    writeFileSync(file, JSON.stringify({ knowledgeBase: { path: '/notes/vault', write: true } }))
    const settings = await new ChatSettingsStore(file, () => {}).load()
    expect(settings.knowledgeBase).toEqual({ path: '/notes/vault', write: true })
    expect(knowledgeBaseKind(settings.knowledgeBase!)).toBe('obsidian')
  })

  it.each(['markdown', 'obsidian'] as const)('persists %s mode and keeps it for an older client changing write access', async (kind) => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    await store.update({ knowledgeBase: { path: '/notes', write: true, kind } })
    expect((await new ChatSettingsStore(file, () => {}).load()).knowledgeBase).toEqual({ path: '/notes', write: true, kind })
    await store.update({ knowledgeBase: { path: '/notes', write: false } })
    expect(store.current().knowledgeBase).toEqual({ path: '/notes', write: false, kind })
    expect((await new ChatSettingsStore(file, () => {}).load()).knowledgeBase).toEqual({ path: '/notes', write: false, kind })
    await store.update({ knowledgeBase: { path: '/other', write: true } })
    expect(knowledgeBaseKind(store.current().knowledgeBase!)).toBe('obsidian')
    await store.update({ knowledgeBase: null, autoArchiveDays: null, resetAnnouncements: true })
    expect((await new ChatSettingsStore(file, () => {}).load()).knowledgeBase).toBeNull()
  })

  it('switches formats without losing the folder or read-only choice', async () => {
    const store = new ChatSettingsStore(file, () => {})
    await store.load()
    await store.update({ knowledgeBase: { path: '/notes', write: false, kind: 'obsidian' } })
    await store.update({ knowledgeBase: { ...store.current().knowledgeBase!, kind: 'markdown' } })
    expect(store.current().knowledgeBase).toEqual({ path: '/notes', write: false, kind: 'markdown' })
    await store.update({ userBrowser: false })
    expect((await new ChatSettingsStore(file, () => {}).load()).knowledgeBase).toEqual({ path: '/notes', write: false, kind: 'markdown' })
  })
})
