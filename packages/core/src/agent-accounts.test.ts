import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentAccounts, AgentUsage, Terminal } from '@antumi/protocol'
import { AgentAccountStore, type AccountDeps } from './agent-accounts'
import { agentCliAccess } from './agent-cli-access'
import * as adapters from './agents'
import type { CredentialRecord } from './credential-store'
import { UsageService } from './usage-service'
import type { UsageReading } from './usage-source'
import { writeTestNodeCommand } from './test-node-command'

const originalAdapterOf = adapters.adapterOf
const NOW = 1_790_000_000_000

const usage = (account: string, usedPercent: number): AgentUsage => ({
  agent: 'claude', account, status: 'ok', plan: null, error: null, updatedAt: NOW, resetCredits: null,
  windows: [{ kind: 'session', model: null, usedPercent, windowMinutes: 300, resetsAt: NOW + 3_600_000 }]
})

describe('AgentAccountStore', () => {
  let root: string
  let own: string
  let signIns: Array<{ command: string; args: readonly string[]; env: Record<string, string> }>
  let exits: Array<() => void>
  let changes: AgentAccounts[]
  let touched: Array<[string, string, boolean]>
  let ids: string[]
  let bin: string
  const saved = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME }

  const store = (deps: Partial<AccountDeps> = {}) => new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
    signIn: async (argv, env) => {
      signIns.push({ ...argv, env })
      return { id: `t${signIns.length}` } as unknown as Terminal
    },
    waitForExit: () => new Promise((resolve) => exits.push(() => resolve(0))),
    accountChanged: (agent, id, removed) => touched.push([agent, id, removed]),
    changed: (accounts) => changes.push(accounts),
    newId: () => ids.shift() ?? 'extra',
    signOut: async () => {},
    ...deps
  })

  // The saves switchFrom starts without waiting (the active account, kept in the file) are done, so
  // the folder can go: one still writing makes the removal fail when the suite is busy.
  const settled = async (accounts: AgentAccountStore) => {
    await accounts.setAutoSwitch(true)
  }
  // What a finished sign-in leaves for a Claude account: a first sign-in that ends without it is dropped.
  const claudeSignedIn = (id: string) => {
    mkdirSync(path.join(root, 'agent-accounts', 'claude', id), { recursive: true })
    writeFileSync(path.join(root, 'agent-accounts', 'claude', id, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }))
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-accounts-'))
    own = path.join(root, 'own-claude')
    mkdirSync(own, { recursive: true })
    process.env.CLAUDE_CONFIG_DIR = own
    process.env.CODEX_HOME = path.join(root, 'own-codex')
    // No CLI of the machine's own speaks for an account here.
    bin = path.join(root, 'bin')
    mkdirSync(bin)
    vi.stubEnv('PATH', bin)
    vi.stubEnv('GEMINI_HOME', path.join(root, 'own-gemini'))
    signIns = []
    exits = []
    changes = []
    touched = []
    ids = ['work', 'spare']
  })

  afterEach(() => {
    for (const [name, value] of [['CLAUDE_CONFIG_DIR', saved.claude], ['CODEX_HOME', saved.codex]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('lists the user’s own account of each agent that has accounts, active until another is picked', async () => {
    const accounts = store()
    await accounts.load()
    expect(accounts.list()).toMatchObject({
      accounts: [{ id: 'default', agent: 'claude', signedIn: false }, { id: 'default', agent: 'codex', signedIn: false }, { id: 'default', agent: 'antigravity', signedIn: false }, { id: 'default', agent: 'codebuddy' }, { id: 'default', agent: 'trae' }],
      active: { claude: 'default', codex: 'default', antigravity: 'default', codebuddy: 'default', trae: 'default' },
      autoSwitch: true
    })
    expect(await accounts.launch('claude')).toEqual({ id: 'default', env: null })
    expect(await accounts.launch('cursor')).toBeNull()
  })

  it('adds CodeBuddy’s other accounts as API keys, kept in the credential store and run in a folder of their own', async () => {
    const codebuddyOwn = path.join(root, 'own-codebuddy')
    vi.stubEnv('CODEBUDDY_CONFIG_DIR', codebuddyOwn)
    vi.stubEnv('CODEBUDDY_INTERNET_ENVIRONMENT', 'internal')
    const kept = new Map<string, CredentialRecord>()
    const credentials = {
      get: (provider: string, instance: string) => kept.get(`${provider}/${instance}`) ?? null,
      set: async (provider: string, instance: string, record: CredentialRecord) => { kept.set(`${provider}/${instance}`, record) },
      delete: async (provider: string, instance: string) => { kept.delete(`${provider}/${instance}`) }
    }
    const signOuts: string[] = []
    const signInFolders: Array<[string, string | undefined]> = []
    const keyed = () => new AgentAccountStore(path.join(root, 'agent-accounts.json'), path.join(root, 'agent-accounts'), {
      signIn: async (argv, _env, _title, _agent, cwd) => { signInFolders.push([argv.command, cwd]); return { id: 'sign-in' } as unknown as Terminal }, waitForExit: async () => 0, accountChanged: (agent, id, removed) => touched.push([agent, id, removed]),
      changed: (accounts) => changes.push(accounts), newId: () => ids.shift() ?? 'extra', signOut: async (command) => { signOuts.push(command) }, credentials
    })
    const accounts = keyed()
    await accounts.load()
    await expect(accounts.add('codebuddy', 'CN', undefined)).rejects.toMatchObject({ reason: 'account-key-required' })
    await expect(accounts.add('claude', 'x', { apiKey: 'k', edition: 'china' })).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    await expect(accounts.add('codebuddy', 'CN', { apiKey: 'k', edition: 'mars' })).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    const added = await accounts.add('codebuddy', 'CN', { apiKey: 'cn-key', edition: 'china' })
    expect(added).toEqual({ account: expect.objectContaining({ id: 'work', agent: 'codebuddy', label: 'CN', edition: 'china', signedIn: true }) })
    expect(readFileSync(path.join(root, 'agent-accounts.json'), 'utf8')).not.toContain('cn-key')
    const home = path.join(root, 'agent-accounts', 'codebuddy', 'work')
    expect(await accounts.launch('codebuddy', 'work')).toEqual({ id: 'work', env: { CODEBUDDY_CONFIG_DIR: home, CODEBUDDY_API_KEY: 'cn-key', CODEBUDDY_INTERNET_ENVIRONMENT: 'internal' } })
    // Its sessions are the user's own, so a conversation moved to it resumes there.
    expect(existsSync(path.join(codebuddyOwn, 'projects'))).toBe(true)
    expect(realpathSync(path.join(home, 'projects'))).toBe(realpathSync(path.join(codebuddyOwn, 'projects')))
    // The international edition clears an edition the user's shell would otherwise pass on.
    await accounts.setKey('codebuddy', 'work', { apiKey: 'intl-key', edition: 'international' })
    expect((await accounts.launch('codebuddy', 'work'))?.env).toMatchObject({ CODEBUDDY_API_KEY: 'intl-key', CODEBUDDY_INTERNET_ENVIRONMENT: '' })
    await expect(accounts.login('codebuddy', 'work')).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    // The user's own signs in in its CLI, started in an empty folder rather than the home one it warns of.
    await accounts.login('codebuddy', 'default')
    expect(signInFolders).toEqual([['codebuddy', path.join(root, 'agent-accounts', 'codebuddy', '.sign-in')]])
    expect(existsSync(path.join(root, 'agent-accounts', 'codebuddy', '.sign-in'))).toBe(true)
    await expect(accounts.setKey('codebuddy', 'default', { apiKey: 'k', edition: 'china' })).rejects.toMatchObject({ reason: 'account-key-unsupported' })
    const reloaded = keyed()
    await reloaded.load()
    expect(reloaded.list().accounts.find((account) => account.agent === 'codebuddy' && account.id === 'work')).toMatchObject({ signedIn: true, edition: 'international' })
    kept.clear()
    await expect(reloaded.launch('codebuddy', 'work')).rejects.toMatchObject({ reason: 'account-key-missing' })
    await reloaded.remove('codebuddy', 'work')
    expect(signOuts).toEqual([])
    expect(existsSync(home)).toBe(false)
    expect(existsSync(path.join(codebuddyOwn, 'projects'))).toBe(true)
  })

  it('keeps polling Cursor’s own usage alongside managed accounts and after one is removed', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', 'Work')
    claudeSignedIn('work')
    let now = NOW
    const claude = vi.fn(async (_home?: string): Promise<UsageReading> => ({ signedIn: true, windows: [], plan: 'max' }))
    const cursor = vi.fn(async (): Promise<UsageReading> => ({
      signedIn: true, plan: 'Pro', windows: [{ kind: 'monthly', model: null, usedPercent: 42, windowMinutes: 43_200, resetsAt: null }]
    }))
    const service = new UsageService({ claude, cursor }, () => {}, () => now, {}, () => accounts.homes())
    await service.refresh()
    expect(claude.mock.calls).toEqual([[undefined], [path.join(root, 'agent-accounts', 'claude', 'work')]])
    expect(cursor).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(service.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: 'claude', account: 'default', status: 'ok' }),
      expect.objectContaining({ agent: 'claude', account: 'work', status: 'ok' }),
      expect.objectContaining({ agent: 'cursor', account: 'default', status: 'ok', windows: [expect.objectContaining({ kind: 'monthly', usedPercent: 42 })] })
    ]))
    expect(accounts.list().accounts.some((account) => account.agent === 'cursor')).toBe(false)

    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.remove('claude', 'work')
    now += 30_000
    await service.refresh()
    expect(cursor).toHaveBeenCalledTimes(2)
    expect(service.list().map((entry) => [entry.agent, entry.account])).toEqual([['claude', 'default'], ['cursor', 'default']])
  })

  it('adds an account by signing in, in its own folder, and reads who signed in once the terminal ends', async () => {
    const accounts = store()
    await accounts.load()
    const { account } = await accounts.add('claude', 'Work')
    const home = path.join(root, 'agent-accounts', 'claude', 'work')
    expect(account).toMatchObject({ id: 'work', label: 'Work', signedIn: false })
    expect(signIns).toEqual([{ command: 'claude', args: ['auth', 'login'], env: { CLAUDE_CONFIG_DIR: home } }])
    expect(existsSync(path.join(home, 'projects'))).toBe(true)
    writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }))
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@work.com' } }))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    expect(accounts.list().accounts.find((each) => each.id === 'work')).toMatchObject({ signedIn: true, email: 'me@work.com' })
  })

  it('rejects overlapping logins until the terminal exits and post-login sync completes', async () => {
    const adapter = adapters.adapterOf('claude')
    const accountSupport = adapter.accounts!
    let finishSync!: () => void
    const sync = new Promise<void>((resolve) => { finishSync = resolve })
    const afterLogin = vi.fn(() => sync)
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude' ? { ...adapter, accounts: { ...accountSupport, afterLogin } } : originalAdapterOf(agent))
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', 'Work')
    claudeSignedIn('work')
    await expect(accounts.login('claude', 'work')).rejects.toMatchObject({ reason: 'account-login-running' })
    await expect(accounts.remove('claude', 'work')).rejects.toMatchObject({ reason: 'account-login-running' })
    expect(signIns).toHaveLength(1)
    exits.shift()?.()
    await vi.waitFor(() => expect(afterLogin).toHaveBeenCalledOnce())
    await expect(accounts.login('claude', 'work')).rejects.toMatchObject({ reason: 'account-login-running' })
    finishSync()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.login('claude', 'work')
    expect(signIns).toHaveLength(2)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(2))
  })

  it('rejects removal while in use and keeps the account and home when archival fails', async () => {
    const adapter = adapters.adapterOf('claude')
    const beforeRemove = vi.fn(async () => { throw new Error('archive failed') })
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude' ? { ...adapter, accounts: { ...adapter.accounts!, beforeRemove } } : originalAdapterOf(agent))
    let inUse = true
    const accounts = store({ inUse: (agent, id) => inUse && agent === 'claude' && id === 'work' })
    await accounts.load()
    await accounts.add('claude', 'Work')
    claudeSignedIn('work')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.activate('claude', 'work')
    const file = path.join(root, 'agent-accounts.json')
    const home = path.join(root, 'agent-accounts', 'claude', 'work')
    const saved = readFileSync(file, 'utf8')
    await expect(accounts.remove('claude', 'work')).rejects.toMatchObject({ reason: 'account-in-use' })
    expect(beforeRemove).not.toHaveBeenCalled()
    expect(readFileSync(file, 'utf8')).toBe(saved)
    inUse = false
    await expect(accounts.remove('claude', 'work')).rejects.toThrow('archive failed')
    expect(beforeRemove).toHaveBeenCalledExactlyOnceWith(home)
    expect(readFileSync(file, 'utf8')).toBe(saved)
    expect(accounts.exists('claude', 'work')).toBe(true)
    expect(accounts.activeOf('claude')).toBe('work')
    expect(existsSync(home)).toBe(true)
    expect(realpathSync(path.join(home, 'projects'))).toBe(realpathSync(path.join(own, 'projects')))
    expect(touched).toEqual([['claude', 'work', false]])
  })

  it('releases idle sessions before archiving and deleting an account', async () => {
    const order: string[] = []
    const adapter = adapters.adapterOf('claude')
    const beforeRemove = vi.fn(async () => { order.push('archive') })
    vi.spyOn(adapters, 'adapterOf').mockImplementation((agent) => agent === 'claude' ? { ...adapter, accounts: { ...adapter.accounts!, beforeRemove } } : originalAdapterOf(agent))
    let busy = false
    const releaseIdle = vi.fn(async () => { order.push('releaseIdle') })
    const accounts = store({
      inUse: (agent, id) => busy && agent === 'claude' && id === 'work',
      releaseIdle
    })
    await accounts.load()
    await accounts.add('claude', 'Work')
    claudeSignedIn('work')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.remove('claude', 'work')
    expect(releaseIdle).toHaveBeenCalledExactlyOnceWith('claude', 'work')
    expect(order).toEqual(['releaseIdle', 'archive'])
    expect(accounts.exists('claude', 'work')).toBe(false)

    // Still refuses when a turn starts concurrently while idle sessions are stopping.
    const second = (await accounts.add('claude', 'Work2')).account
    claudeSignedIn(second.id)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(3))
    const raced = store({
      inUse: (agent, id) => busy && agent === 'claude' && id === 'work',
      releaseIdle: async () => { busy = true }
    })
    await raced.load()
    const created = raced.list().accounts.find((each) => each.agent === 'claude' && each.id !== 'default')!
    busy = false
    const raced2 = store({
      inUse: (agent, id) => busy && agent === 'claude' && id === created.id,
      releaseIdle: async () => { busy = true }
    })
    await raced2.load()
    await expect(raced2.remove('claude', created.id)).rejects.toMatchObject({ reason: 'account-in-use' })
    expect(raced2.exists('claude', created.id)).toBe(true)
  })

  it('keeps a sign-in it cannot check, and drops one Claude Code says is gone', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', 'Work')
    const home = path.join(root, 'agent-accounts', 'claude', 'work')
    writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    const signedIn = () => accounts.list().accounts.find((each) => each.id === 'work')?.signedIn
    rmSync(path.join(home, '.credentials.json'))
    await accounts.refreshIdentity('claude', 'work')
    expect(signedIn()).toBe(true)
    writeTestNodeCommand(bin, 'claude', 'process.stdout.write(JSON.stringify({ loggedIn: false })); process.exit(1)')
    await accounts.refreshIdentity('claude', 'work')
    expect(signedIn()).toBe(false)
  })

  it('starts the agent in the active account’s folder, and keeps the pick across a restart', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', null)
    await accounts.activate('claude', 'work')
    const home = path.join(root, 'agent-accounts', 'claude', 'work')
    expect(await accounts.launch('claude')).toEqual({ id: 'work', env: { CLAUDE_CONFIG_DIR: home } })
    const again = store()
    await again.load()
    expect(again.activeOf('claude')).toBe('work')
    await expect(again.activate('claude', 'nope')).rejects.toMatchObject({ reason: 'account-unknown' })
  })

  it('moves an agent off a spent account to the one with the most room, and only once', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', null)
    await accounts.add('claude', null)
    // Signed in, as a finished sign-in would find them.
    for (const id of ['work', 'spare']) writeFileSync(path.join(root, 'agent-accounts', 'claude', id, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }))
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    const readings = [usage('default', 100), usage('work', 70), usage('spare', 20)]
    expect(accounts.switchFrom('claude', 'default', readings, NOW)).toBe('spare')
    expect(accounts.activeOf('claude')).toBe('spare')
    // Another conversation hitting the same limit finds the agent moved already.
    expect(accounts.switchFrom('claude', 'default', readings, NOW)).toBe('spare')
    await accounts.setAutoSwitch(false)
    expect(accounts.switchFrom('claude', 'spare', [...readings, usage('spare', 100)], NOW)).toBeNull()
  })

  it('runs a TRAE account in a TRAE_HOME of its own, and moves off a spent one to another that is signed in, with no reading to go by', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    await accounts.add('trae', null)
    await accounts.add('trae', null)
    const folder = (id: string) => path.join(root, 'agent-accounts', 'trae', id)
    // Signed in as a finished `traecli login` leaves it: auth.json under cli/.
    for (const id of ['work', 'spare']) {
      mkdirSync(path.join(folder(id), 'cli'), { recursive: true })
      writeFileSync(path.join(folder(id), 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: `${id}@mail.com` } }))
    }
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    expect(accounts.list().accounts.filter((account) => account.agent === 'trae').map((account) => [account.id, account.signedIn, account.email])).toEqual([
      ['default', false, null], ['work', true, 'work@mail.com'], ['spare', true, 'spare@mail.com']
    ])
    await accounts.activate('trae', 'work')
    expect(await accounts.launch('trae')).toEqual({ id: 'work', env: { TRAE_HOME: folder('work') } })
    // TRAE reports no allowance: the account the limit hit has no reading, nor has the one it moves to.
    expect(accounts.switchFrom('trae', 'work', [], NOW)).toBe('spare')
    expect(accounts.activeOf('trae')).toBe('spare')
    // The user's own account is not signed in here, so it is never moved to.
    expect(accounts.switchFrom('trae', 'spare', [], NOW)).toBe('work')
    await settled(accounts)
  })

  it('signs a TRAE account in at the site it was added for, keeps that for a later sign-in, and refuses a site it does not have', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    // No site given: the first one, China.
    const china = (await accounts.add('trae', null)).account
    expect(signIns.at(-1)).toMatchObject({ command: 'traecli', args: ['--enable', 'personal_user_login', 'login', '--personal'] })
    expect(signIns.at(-1)!.env).toMatchObject({ TRAE_HOME: path.join(root, 'agent-accounts', 'trae', china.id) })
    expect(signIns.at(-1)!.env.TRAECLI_LOGIN_URL).toBeUndefined()
    expect(signIns.at(-1)!.env.TRAECLI_ACCOUNT_API_HOST).toBeUndefined()
    expect(china.site).toBe('cn')
    const abroad = (await accounts.add('trae', 'abroad', undefined, 'intl')).account
    expect(abroad.site).toBe('intl')
    expect(signIns.at(-1)!.env).toMatchObject({ TRAE_HOME: path.join(root, 'agent-accounts', 'trae', abroad.id), TRAECLI_LOGIN_URL: 'https://www.trae.ai', TRAECLI_ACCOUNT_API_HOST: 'https://api-sg-central.trae.ai' })
    // Both signed in, so neither is dropped when its terminal ends. Signing in again (its login lapsed) goes
    // to the same site without asking.
    for (const id of [china.id, abroad.id]) {
      mkdirSync(path.join(root, 'agent-accounts', 'trae', id, 'cli'), { recursive: true })
      writeFileSync(path.join(root, 'agent-accounts', 'trae', id, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: id } }))
    }
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    await accounts.login('trae', abroad.id)
    expect(signIns.at(-1)!.env).toMatchObject({ TRAECLI_LOGIN_URL: 'https://www.trae.ai', TRAECLI_ACCOUNT_API_HOST: 'https://api-sg-central.trae.ai' })
    await accounts.login('trae', china.id)
    expect(signIns.at(-1)!.env.TRAECLI_LOGIN_URL).toBeUndefined()
    expect(signIns.at(-1)!.env.TRAECLI_ACCOUNT_API_HOST).toBeUndefined()
    // Kept across a restart.
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(4))
    const again = store()
    await again.load()
    expect(again.list().accounts.find((account) => account.id === abroad.id)?.site).toBe('intl')
    await expect(accounts.add('trae', null, undefined, 'mars')).rejects.toMatchObject({ reason: 'account-site-unknown' })
    // An agent with one site takes none, and records none.
    const claude = (await accounts.add('claude', null)).account
    expect(claude.site ?? null).toBeNull()
    await settled(accounts)
  })

  it('drops a TRAE account that signed in as the same person as another, since the browser still held that session, says so, and keeps a different one', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const duplicates: Array<[string, string]> = []
    const accounts = store({ duplicate: (agent, same) => duplicates.push([agent, same]) })
    await accounts.load()
    const folder = (id: string) => path.join(root, 'agent-accounts', 'trae', id)
    const signInAs = (id: string, name: string) => {
      mkdirSync(path.join(folder(id), 'cli'), { recursive: true })
      writeFileSync(path.join(folder(id), 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: name } }))
    }
    const ids = () => accounts.list().accounts.filter((account) => account.agent === 'trae').map((account) => account.id)
    const first = (await accounts.add('trae', null)).account
    signInAs(first.id, 'alice')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['trae', first.id, false]]))
    // The next sign-in was offered the browser's session of the first and took it: a second slot for alice.
    const second = (await accounts.add('trae', null)).account
    signInAs(second.id, 'alice')
    exits.shift()?.()
    await vi.waitFor(() => expect(duplicates).toEqual([['trae', first.id]]))
    expect(ids()).toEqual(['default', first.id])
    expect(existsSync(folder(second.id))).toBe(false)
    expect(touched).toEqual([['trae', first.id, false], ['trae', second.id, true]])
    // Someone else is kept, and says nothing.
    const third = (await accounts.add('trae', null)).account
    signInAs(third.id, 'bob')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(3))
    expect(ids()).toEqual(['default', first.id, third.id])
    expect(duplicates).toHaveLength(1)
    // Signing in again to alice's own account, as alice, is not a duplicate of itself.
    await accounts.login('trae', first.id)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(4))
    expect(ids()).toContain(first.id)
    expect(duplicates).toHaveLength(1)
    // Nor does an account that is another's twin only by a missing name count: no name, no match.
    const nameless = (await accounts.add('trae', null)).account
    mkdirSync(path.join(folder(nameless.id), 'cli'), { recursive: true })
    writeFileSync(path.join(folder(nameless.id), 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r' } }))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(5))
    expect(ids()).toContain(nameless.id)
    expect(duplicates).toHaveLength(1)
    await settled(accounts)
  })

  it('drops an account whose first sign-in ended without it signed in, and keeps one that signed in or one signing in again', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    const folder = (id: string) => path.join(root, 'agent-accounts', 'trae', id)
    const trae = () => accounts.list().accounts.filter((account) => account.agent === 'trae').map((account) => account.id)
    const signInAs = (id: string) => {
      mkdirSync(path.join(folder(id), 'cli'), { recursive: true })
      writeFileSync(path.join(folder(id), 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: id } }))
    }
    // Cancelled: the terminal ended and nothing was signed in. The name, its links and its folder go.
    const cancelled = (await accounts.add('trae', 'cancelled')).account
    expect(trae()).toContain(cancelled.id)
    expect(existsSync(folder(cancelled.id))).toBe(true)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['trae', cancelled.id, true]]))
    expect(trae()).toEqual(['default'])
    expect(existsSync(folder(cancelled.id))).toBe(false)
    // Signed in: kept.
    const kept = (await accounts.add('trae', 'kept')).account
    signInAs(kept.id)
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    expect(trae()).toEqual(['default', kept.id])
    // Signing in again to an account that exists never removes it, whatever happens.
    await accounts.login('trae', kept.id)
    rmSync(path.join(folder(kept.id), 'cli', 'auth.json'))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(3))
    expect(trae()).toEqual(['default', kept.id])
    expect(existsSync(folder(kept.id))).toBe(true)
    // The user's own account is not the sign-in's to drop; the unsaved list entry for it stays.
    expect(trae()).toContain('default')
    // What the sign-in's links led to is untouched.
    expect(existsSync(traeOwn)).toBe(true)
    await settled(accounts)
  })

  it('keeps an account whose first sign-in could not be checked, as while its CLI is being updated', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    const added = (await accounts.add('trae', 'updating')).account
    const release = agentCliAccess.reserve('trae')
    try {
      exits.shift()?.()
      await vi.waitFor(() => expect(touched).toEqual([['trae', added.id, false]]))
    } finally {
      release()
    }
    expect(accounts.exists('trae', added.id)).toBe(true)
    expect(existsSync(path.join(root, 'agent-accounts', 'trae', added.id))).toBe(true)
    await settled(accounts)
  })

  it('does not drop an unsigned account that a conversation has come to run on, or that is being signed in to again, by the time its first sign-in is judged', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    let inUse = false
    const accounts = store({ inUse: (agent) => inUse && agent === 'trae' })
    await accounts.load()
    const folder = (id: string) => path.join(root, 'agent-accounts', 'trae', id)
    // A conversation is on the account when its first sign-in ends without it signed in: it stays.
    const busy = (await accounts.add('trae', 'busy')).account
    inUse = true
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['trae', busy.id, false]]))
    expect(accounts.exists('trae', busy.id)).toBe(true)
    expect(existsSync(folder(busy.id))).toBe(true)
    // Another sign-in to it begins before the first one is judged: the first does not take the account from it.
    inUse = false
    const again = (await accounts.add('trae', 'again')).account
    const first = exits.shift()!
    // Its second sign-in is refused while the first is running, so the first is judged alone.
    await expect(accounts.login('trae', again.id)).rejects.toMatchObject({ reason: 'account-login-running' })
    first()
    await vi.waitFor(() => expect(touched).toEqual([['trae', busy.id, false], ['trae', again.id, true]]))
    expect(accounts.exists('trae', again.id)).toBe(false)
    expect(existsSync(folder(again.id))).toBe(false)
    await settled(accounts)
  })

  it('knows the terminal of an account\'s running sign-in, and of no other, nor once it is over', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    expect(accounts.loginTerminal('trae', 'default')).toBeNull()
    const added = (await accounts.add('trae', 'one')).account
    // The terminal the sign-in was started in (the store's test double names them t1, t2, ...).
    expect(accounts.loginTerminal('trae', added.id)).toBe('t1')
    expect(accounts.loginTerminal('trae', 'nobody')).toBeNull()
    expect(accounts.loginTerminal('claude', added.id)).toBeNull()
    // Over: signed in, so kept, and no terminal to ask for an address any more.
    mkdirSync(path.join(root, 'agent-accounts', 'trae', added.id, 'cli'), { recursive: true })
    writeFileSync(path.join(root, 'agent-accounts', 'trae', added.id, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r', user_name: 'one' } }))
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(1))
    expect(accounts.loginTerminal('trae', added.id)).toBeNull()
    // Signing in again to it has its own terminal.
    await accounts.login('trae', added.id)
    expect(accounts.loginTerminal('trae', added.id)).toBe('t2')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toHaveLength(2))
    expect(accounts.loginTerminal('trae', added.id)).toBeNull()
    await settled(accounts)
  })

  it('takes TRAE accounts in turn, the one that ran out longest ago first, when nothing says how much each has left', async () => {
    const traeOwn = path.join(root, 'own-trae')
    mkdirSync(path.join(traeOwn, 'cli'), { recursive: true })
    vi.stubEnv('TRAE_HOME', traeOwn)
    const accounts = store()
    await accounts.load()
    for (let i = 0; i < 3; i++) await accounts.add('trae', null)
    const ids = ['work', 'spare', 'extra']
    for (const id of ids) {
      mkdirSync(path.join(root, 'agent-accounts', 'trae', id, 'cli'), { recursive: true })
      writeFileSync(path.join(root, 'agent-accounts', 'trae', id, 'cli', 'auth.json'), JSON.stringify({ trae: { refresh_token: 'r' } }))
    }
    exits.splice(0).forEach((exit) => exit())
    await vi.waitFor(() => expect(touched).toHaveLength(3))
    await accounts.activate('trae', 'work')
    expect(accounts.switchFrom('trae', 'work', [], NOW)).toBe('spare')
    // The first account is not handed back while a third has not been tried.
    expect(accounts.switchFrom('trae', 'spare', [], NOW + 1)).toBe('extra')
    expect(accounts.switchFrom('trae', 'extra', [], NOW + 2)).toBe('work')
    expect(accounts.switchFrom('trae', 'work', [], NOW + 3)).toBe('spare')
    await settled(accounts)
  })

  it('removes an account, its links and folder, never what they lead to, and falls back to the user’s own', async () => {
    const accounts = store()
    await accounts.load()
    await accounts.add('claude', null)
    claudeSignedIn('work')
    await accounts.activate('claude', 'work')
    writeFileSync(path.join(own, 'projects', 'kept.jsonl'), '{}')
    exits.shift()?.()
    await vi.waitFor(() => expect(touched).toEqual([['claude', 'work', false]]))
    await accounts.remove('claude', 'work')
    expect(existsSync(path.join(root, 'agent-accounts', 'claude', 'work'))).toBe(false)
    expect(existsSync(path.join(own, 'projects', 'kept.jsonl'))).toBe(true)
    expect(accounts.activeOf('claude')).toBe('default')
    expect(touched.at(-1)).toEqual(['claude', 'work', true])
    await expect(accounts.remove('claude', 'default')).rejects.toMatchObject({ reason: 'account-default' })
  })
})
