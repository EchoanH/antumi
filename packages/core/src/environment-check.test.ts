import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnvironmentService, findOnPath, parseVersion } from './environment-check'

describe('environment check', () => {
  let root: string
  let bin: string
  const fakeTool = (name: string, says: string) => {
    const file = path.join(bin, name)
    writeFileSync(file, `#!/bin/sh\necho "${says}"\n`)
    chmodSync(file, 0o755)
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-environment-'))
    bin = path.join(root, 'bin')
    mkdirSync(bin)
    // Antigravity's server is found in Antumi's own folder, not on the path.
    vi.stubEnv('ANTUMI_HOME', root)
    // Its agy CLI is also looked for in the user's own ~/.local/bin, whatever the path says: a machine
    // that has it would add a runtime to the Antigravity check. The user's folder is an empty one here.
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
  })
  afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })
  // These agents offer installation even when no companion app is present.
  const others = (installations: readonly { agent: string }[] = []) => installations.filter((each) => each.agent !== 'antigravity' && each.agent !== 'kimi' && each.agent !== 'gemini' && each.agent !== 'codebuddy' && each.agent !== 'codearts' && each.agent !== 'trae' && each.agent !== 'omp')

  it('reads the first dotted triple as the version', () => {
    expect(parseVersion('git version 2.39.3 (Apple Git-145)')).toBe('2.39.3')
    expect(parseVersion('2.1.263 (Claude Code)')).toBe('2.1.263')
    expect(parseVersion('codex-cli 0.156.1')).toBe('0.156.1')
    expect(parseVersion('nothing here')).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('reports the active authentication source and notices a switch back to an account', async () => {
    fakeTool('codex', 'codex-cli 0.170.0')
    const legacy = vi.fn(async () => false)
    const identify = vi.fn<() => Promise<{ signedIn: boolean; authSource: 'account' | 'native-provider' }>>()
      .mockResolvedValueOnce({ signedIn: true, authSource: 'native-provider' })
      .mockResolvedValueOnce({ signedIn: true, authSource: 'account' })
    const changed = vi.fn()
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: { codex: legacy }, authentication: { codex: identify }, changed })
    expect((await service.check()).checks.find((check) => check.tool === 'codex')).toMatchObject({ signedIn: true, authSource: 'native-provider' })
    expect((await service.check(true)).checks.find((check) => check.tool === 'codex')).toMatchObject({ signedIn: true, authSource: 'account' })
    expect(legacy).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it.skipIf(process.platform === 'win32')('finds only what the path can run', async () => {
    fakeTool('git', 'git version 9.9.9')
    writeFileSync(path.join(bin, 'claude'), 'not executable')
    expect(await findOnPath('git', `${root}${path.delimiter}${bin}`, process.platform)).toBe(path.join(bin, 'git'))
    expect(await findOnPath('claude', bin, process.platform)).toBeNull()
    expect(await findOnPath('codex', '', process.platform)).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('reports each tool, its version and whether it is signed in', async () => {
    fakeTool('git', 'git version 9.9.9')
    fakeTool('claude', '2.1.263 (Claude Code)')
    const service = new EnvironmentService({
      pathEnv: bin,
      platform: process.platform,
      applicationDirs: [root],
      signedIn: { claude: async () => false, codex: async () => true },
      now: () => 1000
    })
    const environment = await service.check()
    expect(environment).toEqual({
      checks: [
        { tool: 'git', status: 'ok', version: '9.9.9', path: path.join(bin, 'git'), signedIn: null },
        { tool: 'claude', status: 'ok', version: '2.1.263', path: path.join(bin, 'claude'), signedIn: false },
        { tool: 'codex', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'cursor', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'opencode', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'pi', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'dsh', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'antigravity', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'zcode', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'kimi', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'gemini', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'codebuddy', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'codearts', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'trae', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'omp', status: 'missing', version: null, path: null, signedIn: null },
        { tool: 'hermes', status: 'missing', version: null, path: null, signedIn: null }
      ],
      detectedAgents: [{ id: 'claude', name: 'Claude Code', locations: [{ source: 'cli', path: path.join(bin, 'claude') }] }],
      // Antumi downloads Antigravity's server itself, so offers it with no application found.
      cliInstallations: [expect.objectContaining({ agent: 'antigravity' }), expect.objectContaining({ agent: 'kimi' }), expect.objectContaining({ agent: 'gemini' }), expect.objectContaining({ agent: 'codebuddy' }), expect.objectContaining({ agent: 'codearts' }), expect.objectContaining({ agent: 'trae' }), expect.objectContaining({ agent: 'omp' })],
      searchPath: [bin],
      checkedAt: 1000
    })
  })

  it.skipIf(process.platform === 'win32')('keeps the last answer until asked again', async () => {
    let now = 1000
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {}, now: () => now })
    const first = await service.check()
    fakeTool('git', 'git version 9.9.9')
    expect(await service.check()).toBe(first)
    expect((await service.check(true)).checks[0]).toMatchObject({ tool: 'git', status: 'ok' })
    now += 10 * 60_000
    fakeTool('codex', 'codex-cli 0.156.1')
    expect((await service.check()).checks[2]).toMatchObject({ tool: 'codex', version: '0.156.1' })
  })

  it.skipIf(process.platform === 'win32')('refreshes after a pending look so a completed install is not missed', async () => {
    fakeTool('claude', '2.1.263 (Claude Code)')
    let started = () => {}
    let release = () => {}
    let calls = 0
    const checking = new Promise<void>((resolve) => { started = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {
      claude: async () => { if (++calls === 1) { started(); await gate } return true }
    } })
    const beforeInstall = service.check()
    await checking
    fakeTool('cursor-agent', 'cursor 1.0.0')
    const afterInstall = service.check(true)
    release()
    expect((await beforeInstall).checks.find((each) => each.tool === 'cursor')?.status).toBe('missing')
    expect((await afterInstall).checks.find((each) => each.tool === 'cursor')?.path).toBe(path.join(bin, 'cursor-agent'))
  })

  it.skipIf(process.platform === 'win32')('calls a tool that will not say its version found but unknown', async () => {
    const file = path.join(bin, 'codex')
    writeFileSync(file, '#!/bin/sh\nexit 1\n')
    chmodSync(file, 0o755)
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: { codex: async () => { throw new Error('no') } } })
    expect((await service.check()).checks[2]).toEqual({ tool: 'codex', status: 'unknown', version: null, path: file, signedIn: null, problem: 'probe-failed' })
  })

  it.skipIf(process.platform === 'win32')('finds an application without its CLI, then groups both installations', async () => {
    const application = path.join(root, 'Cursor.app')
    mkdirSync(path.join(application, 'Contents'), { recursive: true })
    writeFileSync(path.join(application, 'Contents', 'Info.plist'), 'cursor')
    const service = new EnvironmentService({ pathEnv: bin, platform: 'darwin', applicationDirs: [root], signedIn: {} })
    expect((await service.check()).detectedAgents).toEqual([
      { id: 'cursor', name: 'Cursor', locations: [{ source: 'application', path: application }] }
    ])
    expect(others((await service.check()).cliInstallations)).toEqual([{ agent: 'cursor', shell: 'bash', command: 'curl https://cursor.com/install -fsS | bash' }])

    fakeTool('cursor-agent', 'cursor 1.0.0')
    fakeTool('gemini', 'gemini 1.0.0')
    expect((await service.check(true)).detectedAgents).toEqual([
      { id: 'cursor', name: 'Cursor', locations: [
        { source: 'cli', path: path.join(bin, 'cursor-agent') },
        { source: 'application', path: application }
      ], cliCheck: { status: 'responded', version: '1.0.0', reason: null } },
      { id: 'gemini', name: 'Gemini CLI', locations: [{ source: 'cli', path: path.join(bin, 'gemini') }],
        cliCheck: { status: 'responded', version: '1.0.0', reason: null } }
    ])
    expect(others((await service.check()).cliInstallations)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('takes the ChatGPT app for Codex and offers its CLI', async () => {
    const application = path.join(root, 'ChatGPT.app')
    mkdirSync(path.join(application, 'Contents'), { recursive: true })
    writeFileSync(path.join(application, 'Contents', 'Info.plist'), 'chatgpt')
    const service = new EnvironmentService({ pathEnv: bin, platform: 'darwin', applicationDirs: [root], signedIn: {} })
    expect((await service.check()).detectedAgents).toEqual([
      { id: 'codex', name: 'Codex', locations: [{ source: 'application', path: application }] }
    ])
    expect(others((await service.check()).cliInstallations)).toEqual([{ agent: 'codex', shell: 'bash', command: 'npm install -g @openai/codex' }])
  })

  it.each([
    { platform: 'win32', application: 'cursor/Cursor.exe', shell: 'powershell' },
    { platform: 'linux', application: 'cursor/cursor', shell: 'bash' }
  ] as const)('finds an app without its CLI on $platform', async ({ platform, application, shell }) => {
    const file = path.join(root, application)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '', { mode: 0o755 })
    const service = new EnvironmentService({ pathEnv: bin, platform, applicationDirs: [root], signedIn: {} })
    const environment = await service.check()
    expect(environment.detectedAgents).toEqual([{ id: 'cursor', name: 'Cursor', locations: expect.arrayContaining([{ source: 'application', path: file }]) }])
    expect(others(environment.cliInstallations)).toEqual([expect.objectContaining({ agent: 'cursor', shell })])
    if (platform === 'win32') {
      writeFileSync(path.join(bin, 'cursor-agent.cmd'), '@echo off\r\n')
      const installed = await service.check(true)
      expect(installed.checks.find((each) => each.tool === 'cursor')).toMatchObject({ status: 'unknown', path: path.join(bin, 'cursor-agent.cmd') })
      expect(others(installed.cliInstallations)).toEqual([])
    }
  })

  it.skipIf(process.platform === 'win32')('reports a CLI that does not answer --version without claiming it works', async () => {
    const file = path.join(bin, 'gemini')
    writeFileSync(file, '#!/bin/sh\nexit 1\n')
    chmodSync(file, 0o755)
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {} })
    expect((await service.check()).detectedAgents).toEqual([
      { id: 'gemini', name: 'Gemini CLI', locations: [{ source: 'cli', path: file }],
        cliCheck: { status: 'unverified', version: null, reason: 'probe-failed' } }
    ])
  })

  it('keeps a Windows command shim discoverable without trying to execute it directly', async () => {
    const file = path.join(bin, 'gemini.cmd')
    writeFileSync(file, '@echo off\r\n')
    const service = new EnvironmentService({ pathEnv: bin, platform: 'win32', applicationDirs: [], signedIn: {} })
    expect((await service.check()).detectedAgents).toEqual([
      { id: 'gemini', name: 'Gemini CLI', locations: [{ source: 'cli', path: file }],
        cliCheck: { status: 'unverified', version: null, reason: 'windows-shim' } }
    ])
  })

  it.skipIf(process.platform === 'win32')('announces actual discovery changes but not unchanged refreshes', async () => {
    const changes: string[][] = []
    const service = new EnvironmentService({ pathEnv: bin, platform: process.platform, applicationDirs: [root], signedIn: {},
      changed: (environment) => changes.push((environment.detectedAgents ?? []).map((agent) => agent.id)) })
    await service.check()
    await service.check(true)
    expect(changes).toEqual([[]])
    fakeTool('gemini', 'gemini 1.0.0')
    await service.check(true)
    expect(changes).toEqual([[], ['gemini']])
  })
})
