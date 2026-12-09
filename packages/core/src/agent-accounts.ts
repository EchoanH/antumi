import { applyActiveAgentProxy, buildActiveAgentChildEnv, refreshActiveAgentProxy } from './agent-proxy'
import { agentCliAccess } from './agent-cli-access'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { AccountAuthCommand } from './agent-command'
import { z } from 'zod'
import {
  AGENT_KINDS, AgentAccountId, AgentKind, DEFAULT_ACCOUNT, accountsSupported, activeAccount, agentDescriptor, pickAccount, quotaVerdict, accountUsage,
  type AccountCredits, type AccountKey, type AgentAccount, type AgentAccounts, type AgentUsage, type BrowserSignInState, type Terminal
} from '@antumi/protocol'
import { planLaunch, readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { adapterOf } from './agents'
import type { AccountSession as Session, AccountSupport, CreditsAuth } from './agents/agent-adapter'
import type { CredentialStore } from './credential-store'
import { Rejection } from './rejection'
import type { UsageIdentity } from './usage-source'

// What the file keeps of an account; whether it is signed in is read again at each load.
const Saved = z.object({
  id: AgentAccountId,
  agent: AgentKind,
  label: z.string().nullable(),
  email: z.string().nullable(),
  plan: z.string().nullable(),
  createdAt: z.number(),
  // An account that signs in with an API key, for this edition; its key is in the credential store.
  edition: z.string().nullable().optional(),
  // Where its sign-in was done, for an agent with several sites (its descriptor's accountSites).
  site: z.string().nullable().optional(),
  // Claims the day's check-in by itself (agent's descriptor accountCredits): the user's choice, off until they make it.
  checkin: z.boolean().optional()
})
type Saved = z.infer<typeof Saved>
const SavedFile = z.object({
  version: z.literal(1),
  accounts: z.array(Saved),
  active: z.partialRecord(AgentKind, AgentAccountId),
  autoSwitch: z.boolean()
})

const LOGOUT_TIMEOUT_MS = 30_000

export type AccountDeps = {
  // Signs in, in a terminal the user follows.
  signIn(argv: AccountAuthCommand, env: Record<string, string>, title: string, agent?: AgentKind, cwd?: string, unsetEnv?: readonly string[]): Promise<Terminal>
  waitForExit(terminalId: string): Promise<number | null>
  // An account was signed in, or out, or removed: its usage is worth reading now, or no more.
  accountChanged(agent: AgentKind, id: string, removed: boolean): void
  // A committed identity transition invalidates usage synchronously, before the account is announced.
  usageIdentityChanged?(agent: AgentKind, id: string, signedIn: boolean, readToken?: object): void
  changed(accounts: AgentAccounts): void
  // A sign-in that was meant to add an account signed in as the one `same` already is, and was dropped.
  duplicate?(agent: AgentKind, same: string): void
  inUse?(agent: AgentKind, id: string): boolean
  // Stops idle conversations still holding a process on this account before logout and archiving.
  releaseIdle?(agent: AgentKind, id: string): Promise<void>
  newId?(): string
  // Runs the CLI's sign-out to its end, whatever it says.
  signOut?(command: string, args: readonly string[], env: Record<string, string>, unsetEnv?: readonly string[]): Promise<void>
  // The agent sessions an account's stages ran, for a folder that moves where its sessions are kept (WorkBuddy's).
  accountSessions?(agent: AgentKind, id: string): readonly string[]
  // Where an account's API key is kept, never in the accounts file.
  credentials?: Pick<CredentialStore, 'get' | 'set' | 'delete'>
  // The browser sign-in of an agent whose service has one (WorkBuddy), by the edition of the account: asks for the page to open,
  // waits for the user to finish there, renews a session, and gives the headers of the official client its reads go out with.
  browserSignIn?: {
    begin(edition: string): Promise<{ url: string; state: string }>
    complete(edition: string, state: string): Promise<Session>
    renew(edition: string, session: Session, now: number): Promise<Session>
    headers(edition: string, session: Session): Record<string, string>
  }
}

const KEY_CREDENTIAL = 'agent-account'
// A token the user gave an account to read its credits with, apart from the API key it runs on.
const CREDITS_CREDENTIAL = 'agent-account-credits'
const keyInstance = (agent: AgentKind, id: string) => `${agent}/${id}`

// A browser sign-in's session as the credential keeps it (strings only): `source` tells it from a token the user gave.
function payloadOf(session: Session): Record<string, string> {
  return { source: 'browser', token: session.access, userId: session.uid, refresh: session.refresh, expires: String(session.expires), refreshExpiresAt: String(session.refreshExpiresAt), domain: session.domain, enterpriseId: session.enterpriseId, name: session.name ?? '' }
}
function sessionOf(payload: Record<string, string>): Session {
  return { access: payload.token ?? '', refresh: payload.refresh ?? '', expires: Number(payload.expires) || 0, refreshExpiresAt: Number(payload.refreshExpiresAt) || 0, domain: payload.domain ?? '', uid: payload.userId ?? '', enterpriseId: payload.enterpriseId ?? '', name: payload.name || null }
}

// What an agent's process starts on: the account, and the variables pointing it at its folder
// (none for the user's own).
export type AccountLaunch = { id: string; env: Record<string, string> | null }

// Another account of the same agent that is signed in as the same person, by the name each sign-in says.
// A browser that still holds one account's session signs a new sign-in in as that account, so the account
// added for it is a second slot for the first.
function sameSignIn(all: readonly Saved[], account: Saved, signedIn: ReadonlyMap<string, boolean>): string | null {
  if (!account.email) return null
  return all.find((each) => each.agent === account.agent && each.id !== account.id && each.email === account.email && signedIn.get(key(each.agent, each.id)))?.id ?? null
}
// The site an account signs in at, as the agent's descriptor names it; the first (its default) when none is
// given, and none for an agent with a single site.
function siteOf(agent: AgentKind, site: string | undefined): string | null {
  const sites = agentDescriptor(agent).accountSites
  if (!sites?.length) return null
  if (site === undefined) return sites[0]!.id
  if (!sites.some((each) => each.id === site)) throw new Rejection('account-site-unknown', `${agentDescriptor(agent).label} 没有这个登录站点：${site}`)
  return site
}
// The edition a key is for, as the agent's descriptor names it.
function keyEdition(agent: AgentKind, edition: string): string {
  const editions = agentDescriptor(agent).accountKeys?.editions ?? []
  if (!editions.some((each) => each.id === edition)) throw new Rejection('account-key-unsupported', `${agentDescriptor(agent).label} 没有这个版本：${edition}`)
  return edition
}

function support(agent: AgentKind): AccountSupport {
  const accounts = adapterOf(agent).accounts
  if (!accountsSupported(agent) || !accounts) throw new Rejection('account-unsupported', `${agentDescriptor(agent).label} 不支持多账号`)
  return accounts
}

// One account as usage polling sees it: its folder, what the store already knows of its sign-in, and
// a way to read that again before a reading, so a slot that changed hands does not keep old numbers.
export type AccountUsageHome = {
  agent: AgentKind
  id: string
  home: string | undefined
  site: string | null
  signedIn: boolean | null
  identify?: (readToken?: object) => Promise<UsageIdentity>
}

// The agents' accounts (Settings → Agent → 账号): the list in one file, each account but the user's
// own in a folder under `root`, named by its id and never moved, since Claude Code keys its sign-in
// by the folder's exact path. Changes run one at a time.
export class AgentAccountStore {
  private saved: Saved[] = []
  private active: Partial<Record<AgentKind, string>> = {}
  private autoSwitch = true
  private readonly signedIn = new Map<string, boolean>()
  private readonly stableIdentities = new Map<string, string>()
  // The newest check of each slot's sign-in: a check that comes back after a newer one, or after the
  // slot was signed out or removed, must not write the name or sign-in it read before.
  private readonly checkTokens = new Map<string, object>()
  private readonly activeLogins = new Set<string>()
  // The terminal each running sign-in is in, for the address it printed.
  private readonly loginTerminals = new Map<string, string>()
  // When each account last ran out, kept in memory. Among accounts that tie on what a reading says
  // (an agent that reports none, TRAE, ties them all), the one that ran out longest ago goes first,
  // so three accounts take turns instead of the first two passing the limit back and forth.
  private readonly spentAt = new Map<string, number>()
  private chain: Promise<unknown> = Promise.resolve()
  private readonly browserSignIns = new Map<string, BrowserSignInState>()
  private readonly renewals = new Map<string, Promise<void>>()
  private readonly renewalErrors = new Map<string, string>()
  // Browser sign-ins WorkBuddy said are gone: signed out until signed in again, and not asked to renew again.
  private readonly ended = new Set<string>()

  constructor(
    private readonly file: string,
    private readonly root: string,
    private readonly deps: AccountDeps
  ) {}

  async load(): Promise<void> {
    try {
      const raw = await readJsonIfExists(this.file)
      const parsed = raw === undefined ? null : SavedFile.safeParse(raw)
      if (parsed && !parsed.success) console.error(`[antumi-core] ${this.file} is not a list of accounts; ignoring it until one is saved`)
      if (parsed?.success) ({ accounts: this.saved, active: this.active, autoSwitch: this.autoSwitch } = parsed.data)
    } catch (error) {
      console.error(`[antumi-core] cannot read ${this.file}:`, error instanceof Error ? error.message : error)
    }
    await Promise.all(this.list().accounts.map((account) => this.check(account.agent, account.id)))
  }

  list(): AgentAccounts {
    const accounts = AGENT_KINDS.filter(accountsSupported).flatMap((agent) => {
      const own = this.saved.find((each) => each.agent === agent && each.id === DEFAULT_ACCOUNT)
      return [own ?? { id: DEFAULT_ACCOUNT, agent, label: null, email: null, plan: null, createdAt: 0 }, ...this.saved.filter((each) => each.agent === agent && each.id !== DEFAULT_ACCOUNT)]
    })
    return {
      accounts: accounts.map((account): AgentAccount => {
        const reads = Boolean(agentDescriptor(account.agent).accountCredits)
        const { checkin, ...rest } = account
        return { ...rest, signedIn: this.signedIn.get(key(account.agent, account.id)) ?? false, ...(reads ? { credits: this.creditsAuth(account.agent, account.id) !== null, ...(this.creditsFrom(account.agent, account.id) ? { creditsFrom: this.creditsFrom(account.agent, account.id)! } : {}), ...(this.loginNote(account.agent, account.id) ? { loginNote: this.loginNote(account.agent, account.id)! } : {}), checkin: Boolean(checkin) && this.creditsAuth(account.agent, account.id) !== null } : {}) }
      }),
      active: Object.fromEntries(AGENT_KINDS.filter(accountsSupported).map((agent) => [agent, this.activeOf(agent)])),
      autoSwitch: this.autoSwitch
    }
  }

  autoSwitching(): boolean {
    return this.autoSwitch
  }

  activeOf(agent: AgentKind): string {
    const id = activeAccount({ active: this.active }, agent)
    return this.find(agent, id) ? id : DEFAULT_ACCOUNT
  }

  // The folder an account runs in; undefined for the user's own.
  home(agent: AgentKind, id: string): string | undefined {
    return id === DEFAULT_ACCOUNT ? undefined : path.join(this.root, agent, id)
  }

  // Whether the active account has credentials to run with: stored key for a key account, else the adapter's check.
  async activeSignedIn(agent: AgentKind): Promise<boolean | null> {
    const adapter = adapterOf(agent)
    if (accountsSupported(agent)) {
      const id = this.activeOf(agent)
      if (this.find(agent, id)?.edition) return Boolean(this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(agent, id)))
      return adapter.signedIn ? adapter.signedIn(this.home(agent, id)) : null
    }
    return adapter.signedIn ? adapter.signedIn(undefined) : null
  }

  // Where the agent's next process runs, its folder readied; null for an agent without accounts.
  async launch(agent: AgentKind, picked?: string): Promise<AccountLaunch | null> {
    const accounts = adapterOf(agent).accounts
    if (!accountsSupported(agent) || !accounts) return null
    const id = picked ?? this.activeOf(agent)
    this.require(agent, id)
    const home = this.home(agent, id)
    if (!home) {
      if (accounts.own === false) throw new Rejection('account-missing', `还没有可用的 ${agentDescriptor(agent).label} 账号，请在设置 → 账号里添加并登录`)
      return { id, env: null }
    }
    await accounts.prepare(home, this.prepared(agent, id))
    // A login due for renewal is renewed before the agent starts on it: its token is the one it runs on for the whole run.
    await this.renewCredits(agent, id)
    return { id, env: { ...accounts.env(home), ...this.keyEnv(agent, id, accounts) } }
  }

  // An API key account's variables; nothing for one signed in in a terminal.
  private keyEnv(agent: AgentKind, id: string, accounts: AccountSupport): Record<string, string> {
    const edition = this.find(agent, id)?.edition
    if (!edition) return {}
    const apiKey = this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(agent, id))?.payload.apiKey
    if (!apiKey && this.browserLoginGood(agent, id)) {
      // Signed in in the browser: the agent runs on that login, as WorkBuddy's own app does, and so spends the account's own credits.
      const session = sessionOf(this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload ?? {})
      if (accounts.loginToken && this.deps.browserSignIn) // The CLI names the user `anonymous` unless told: the service counts the credits to the id the login was made as.
      return accounts.loginToken(session.access, edition, { ...this.deps.browserSignIn.headers(edition, session), 'X-User-Id': encodeURIComponent(session.uid) })
    }
    if (!apiKey || !accounts.keys) throw new Rejection('account-key-missing', this.find(agent, id)?.edition && agentDescriptor(agent).accountCredits ? (this.creditsFrom(agent, id) === 'browser' ? '这个账号的登录已失效，请在设置 → 账号里重新在浏览器里登录' : '这个账号还没有登录，请在设置 → 账号里点「在浏览器里登录」') : '这个账号没有 API Key，请在设置 → 账号里重新填写')
    return accounts.keys(apiKey, edition)
  }

  // What an account folder's preparation is told of the account: the site it is on, and the sessions it ran.
  private prepared(agent: AgentKind, id: string): { edition: string | null; sessions: () => readonly string[] } {
    return { edition: this.find(agent, id)?.edition ?? null, sessions: () => this.deps.accountSessions?.(agent, id) ?? [] }
  }

  // Whether it is one of the agent's accounts: a conversation may keep one that was removed since.
  exists(agent: AgentKind, id: string): boolean {
    return this.find(agent, id) !== null
  }

  // Usage also reads the user's own login for agents without managed accounts. site and signedIn
  // are what the accounts store already knows, for a usage source that asks the account's own CLI.
  homes(): AccountUsageHome[] {
    const accounts = this.list().accounts
    // An agent without accounts has no sign-in of its own kept here: null leaves that judgement to
    // its usage source rather than calling the user's own login signed out.
    return AGENT_KINDS.flatMap((agent): AccountUsageHome[] => accountsSupported(agent)
      ? accounts.filter((account) => account.agent === agent).map((account) => ({
          agent,
          id: account.id,
          home: this.home(agent, account.id),
          site: account.site ?? null,
          signedIn: account.signedIn,
          identify: (readToken) => this.usageIdentity(agent, account.id, readToken)
        }))
      : [{ agent, id: DEFAULT_ACCOUNT, home: undefined, site: null, signedIn: null }])
  }

  // The account now, for a usage reading: whether it is still kept, and who and whether it is signed
  // in as. Reading it again is what refreshes the accounts file's idea of a sign-in that just changed.
  private async usageIdentity(agent: AgentKind, id: string, readToken?: object): Promise<UsageIdentity> {
    if (!accountsSupported(agent)) return { exists: true, identity: null, signedIn: null }
    if (!this.find(agent, id)) return { exists: false, identity: null, signedIn: null }
    await this.check(agent, id, readToken)
    const current = this.find(agent, id)
    if (!current) return { exists: false, identity: null, signedIn: null }
    const accounts = adapterOf(agent).accounts
    const slot = key(agent, id)
    const identity = accounts?.checkIdentity ? this.stableIdentities.get(slot) ?? null : current.email
    return { exists: true, identity, signedIn: this.signedIn.get(slot) ?? null }
  }

  async refreshIdentity(agent: AgentKind, id: string): Promise<void> {
    // Usage also polls the user's own login of agents without accounts, which has no identity to refresh.
    if (!accountsSupported(agent)) return
    this.require(agent, id)
    await this.check(agent, id)
  }

  // With a key, signed in with it at once; without, in a terminal, unless the agent takes only keys.
  // With `browserEdition` instead of a key, for an agent whose service has a sign-in in the browser (accountCredits): the account is
  // made signed out, for beginBrowserSignIn to sign in; no terminal.
  async add(agent: AgentKind, label: string | null, given?: AccountKey, site?: string, browserEdition?: string): Promise<{ account: AgentAccount; terminal?: Terminal }> {
    const accounts = support(agent)
    const chosenSite = siteOf(agent, site)
    const keys = agentDescriptor(agent).accountKeys
    if (given && !(keys && accounts.keys)) throw new Rejection('account-key-unsupported', `${agentDescriptor(agent).label} 不支持 API Key 账号`)
    const browser = !given && browserEdition !== undefined && Boolean(agentDescriptor(agent).accountCredits) && Boolean(this.deps.browserSignIn)
    if (!given && !browser && keys?.only) throw new Rejection('account-key-required', `${agentDescriptor(agent).label} 的其他账号要用 API Key 添加`)
    const edition = given ? keyEdition(agent, given.edition) : browser ? keyEdition(agent, browserEdition!) : null
    return this.serially(async () => {
      const id = this.deps.newId?.() ?? randomBytes(4).toString('hex')
      const home = this.home(agent, id)!
      // Not yet saved, so told its site here: a new account has run no sessions.
      await accounts.prepare(home, { edition, sessions: () => [] })
      if (given) await this.saveKey(agent, id, given.apiKey)
      // An agent with no account of the user's own runs as its first account that can start (a key's; a browser sign-in's once it ends well).
      if (given && accounts.own === false && this.activeOf(agent) === DEFAULT_ACCOUNT) this.active = { ...this.active, [agent]: id }
      await this.write([...this.saved, { id, agent, label: label || null, email: null, plan: null, createdAt: Date.now(), ...(edition ? { edition } : {}), ...(chosenSite ? { site: chosenSite } : {}) }])
      if (given || browser) {
        this.signedIn.set(key(agent, id), Boolean(given))
        this.deps.changed(this.list())
        this.deps.accountChanged(agent, id, false)
        return { account: this.require(agent, id) }
      }
      const terminal = await this.signIn(agent, id, true)
      return { account: this.require(agent, id), terminal }
    })
  }

  async setKey(agent: AgentKind, id: string, given: AccountKey): Promise<AgentAccount> {
    support(agent)
    const edition = keyEdition(agent, given.edition)
    return this.serially(async () => {
      const current = this.require(agent, id)
      // A new key is a new sign-in: a check that read the old one must not write it back.
      this.checkTokens.delete(key(agent, id))
      if (!current.edition) throw new Rejection('account-key-unsupported', '这个账号在终端里登录，不用 API Key')
      await this.saveKey(agent, id, given.apiKey)
      this.signedIn.set(key(agent, id), true)
      await this.write(this.upsert({ ...this.find(agent, id)!, edition }))
      this.deps.accountChanged(agent, id, false)
      return this.require(agent, id)
    })
  }

  // What reads an account's credits: the service its edition lives on, and the token and user id the user gave. Null where the
  // agent reads none, the account is not one with a key of a service that has them, or none was given.
  creditsAuth(agent: AgentKind, id: string): CreditsAuth | null {
    if (!agentDescriptor(agent).accountCredits) return null
    const origin = adapterOf(agent).accounts?.credits?.origin(this.find(agent, id)?.edition) ?? null
    const payload = this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload
    if (!origin || !payload?.token || !payload.userId) return null
    const edition = this.find(agent, id)?.edition
    const session = payload.source === 'browser' ? sessionOf(payload) : null
    return { origin, token: payload.token, userId: payload.userId, ...(session && edition && this.deps.browserSignIn ? { client: this.deps.browserSignIn.headers(edition, session) } : {}) }
  }

  // The sign-in a WorkBuddy account draws with, renewed first if it is due: the account's own, never another's, and only a browser
  // sign-in (a token the user gave by hand has no client headers and is not renewed, so it is not used to spend credits). Null where
  // the account has none.
  async drawAuth(agent: AgentKind, id: string): Promise<CreditsAuth | null> {
    if (!agentDescriptor(agent).accountCredits || this.creditsFrom(agent, id) !== 'browser') return null
    await this.renewCredits(agent, id)
    return this.creditsAuth(agent, id)
  }

  // Whether an account holds a browser sign-in that can still be used: not said to be gone, and not run out with nothing to renew it.
  private browserLoginGood(agent: AgentKind, id: string): boolean {
    if (this.creditsFrom(agent, id) !== 'browser' || this.ended.has(key(agent, id))) return false
    const payload = this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload
    return !payload || !adapterOf(agent).accounts?.credits?.sessionEnded(sessionOf(payload), Date.now())
  }

  // Where the token an account reads its credits with came from: a sign-in in the browser, which Antumi renews, or one the user gave.
  creditsFrom(agent: AgentKind, id: string): 'browser' | 'token' | null {
    const payload = this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload
    return !payload?.token ? null : payload.source === 'browser' ? 'browser' : 'token'
  }

  // How an account's browser sign-in stands.
  browserSignInState(agent: AgentKind, id: string): BrowserSignInState {
    return this.browserSignIns.get(key(agent, id)) ?? { state: 'none', error: null }
  }

  // What is wrong with an account's browser sign-in, for its row: 'ended' when WorkBuddy said it is gone, else why the last renewal failed.
  private loginNote(agent: AgentKind, id: string): string | null {
    return this.ended.has(key(agent, id)) ? 'ended' : this.renewalErrors.get(key(agent, id)) ?? null
  }

  // Why the last renewal of an account's browser sign-in failed, null when it did not (or none was tried).
  renewalError(agent: AgentKind, id: string): string | null {
    return this.renewalErrors.get(key(agent, id)) ?? null
  }

  // Begins the browser sign-in as WorkBuddy's own app does it: the page for the user to open is returned at once, and the session is
  // kept when the user has finished there. A newer sign-in takes the place of one still waiting.
  async beginBrowserSignIn(agent: AgentKind, id: string): Promise<{ url: string }> {
    this.creditsSupported(agent, id)
    const flow = this.deps.browserSignIn
    const edition = this.find(agent, id)?.edition
    if (!flow || !edition || !this.deps.credentials) throw new Rejection('account-credits-unsupported', '这个版本不能在浏览器里登录')
    const started = await flow.begin(edition)
    const mine: BrowserSignInState = { state: 'waiting', error: null }
    this.browserSignIns.set(key(agent, id), mine)
    void flow.complete(edition, started.state).then(
      async (session) => {
        if (this.browserSignIns.get(key(agent, id)) !== mine) return
        if (!session.uid) throw new Error('WorkBuddy 没有给出账号 ID，登录没有保存')
        await this.keepSession(agent, id, session)
        // An agent whose own account holds no login (WorkBuddy's) cannot run on it: the first account signed in becomes the one it
        // runs as, rather than leaving it on one that cannot start. One the user chose, or a later one, is left as it is.
        if (support(agent).own === false && this.activeOf(agent) === DEFAULT_ACCOUNT) await this.setActive(agent, id)
        if (this.browserSignIns.get(key(agent, id)) === mine) this.browserSignIns.set(key(agent, id), { state: 'done', error: null })
      }
    ).catch((error: unknown) => {
      if (this.browserSignIns.get(key(agent, id)) === mine) this.browserSignIns.set(key(agent, id), { state: 'failed', error: error instanceof Error ? error.message : String(error) })
    })
    return { url: started.url }
  }

  // Spends the refresh token of a browser sign-in that is due for it, once however many ask at the same time, and keeps what it gave.
  // A failure leaves the session as it was, and is said by renewalError; a token the user gave is never renewed.
  async renewCredits(agent: AgentKind, id: string, now = Date.now()): Promise<void> {
    const flow = this.deps.browserSignIn
    const edition = this.find(agent, id)?.edition
    const payload = this.deps.credentials?.get(CREDITS_CREDENTIAL, keyInstance(agent, id))?.payload
    const session = payload?.source === 'browser' ? sessionOf(payload) : null
    if (!flow || !edition || !session || this.ended.has(key(agent, id)) || !adapterOf(agent).accounts?.credits?.renewalDue(session, now)) return
    const running = this.renewals.get(key(agent, id))
    if (running) return running
    const work = (async () => {
      try {
        await this.keepSession(agent, id, await flow.renew(edition, session, now))
        this.renewalErrors.delete(key(agent, id))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // WorkBuddy refusing the refresh token is the sign-in being gone: the account is signed out until it is signed in again, so
        // nothing runs on a login that cannot work and auto-switching moves off it. Any other failure leaves it as it is.
        if ((error as { refused?: boolean } | null)?.refused === true && !this.sessionStillGood(session, now)) {
          this.ended.add(key(agent, id))
          this.renewalErrors.delete(key(agent, id))
          this.signedIn.set(key(agent, id), false)
          this.deps.changed(this.list())
        } else this.renewalErrors.set(key(agent, id), message)
      } finally {
        this.renewals.delete(key(agent, id))
      }
    })()
    this.renewals.set(key(agent, id), work)
    return work
  }

  // A refused refresh does not end a login whose access token still works: it can be used until it runs out.
  private sessionStillGood(session: Session, now: number): boolean {
    return session.expires > 0 && now < session.expires
  }

  private keepSession(agent: AgentKind, id: string, session: Session): Promise<void> {
    return this.serially(async () => {
      this.checkTokens.delete(key(agent, id))
      await this.deps.credentials?.set(CREDITS_CREDENTIAL, keyInstance(agent, id), { kind: 'credits-token', payload: payloadOf(session), account: null, updatedAt: Date.now() })
      this.ended.delete(key(agent, id))
      this.renewalErrors.delete(key(agent, id))
      this.signedIn.set(key(agent, id), true)
      this.deps.accountChanged(agent, id, false)
      this.deps.changed(this.list())
    })
  }

  // Whether the account claims each day's check-in by itself: on the service that has one, with a token held, and the user's say.
  claimsCheckin(agent: AgentKind, id: string): boolean {
    const saved = this.find(agent, id)
    return Boolean(saved?.checkin) && this.creditsAuth(agent, id) !== null && (agentDescriptor(agent).accountCredits?.checkinEditions ?? []).includes(saved?.edition ?? '')
  }

  async setCredits(agent: AgentKind, id: string, given: AccountCredits): Promise<AgentAccount> {
    this.creditsSupported(agent, id)
    return this.serially(async () => {
      if (!this.deps.credentials) throw new Rejection('account-credits-unsupported', '无法保存令牌')
      await this.deps.credentials.set(CREDITS_CREDENTIAL, keyInstance(agent, id), { kind: 'credits-token', payload: { token: given.token, userId: given.userId }, account: null, updatedAt: Date.now() })
      this.deps.accountChanged(agent, id, false)
      this.deps.changed(this.list())
      return this.require(agent, id)
    })
  }

  async clearCredits(agent: AgentKind, id: string): Promise<AgentAccount> {
    this.creditsSupported(agent, id)
    return this.serially(async () => {
      // Taking the token is a sign-out: a check that read the old one must not sign it back in.
      this.checkTokens.delete(key(agent, id))
      await this.deps.credentials?.delete(CREDITS_CREDENTIAL, keyInstance(agent, id))
      this.browserSignIns.delete(key(agent, id))
      this.renewalErrors.delete(key(agent, id))
      this.ended.delete(key(agent, id))
      // A login taken away leaves a key-less account signed out; one with a key goes on running on it.
      if (!this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(agent, id))) this.signedIn.set(key(agent, id), false)
      // No token, no check-in: the choice is kept off with it, so a token given later does not start claiming unasked.
      await this.write(this.upsert({ ...this.find(agent, id)!, checkin: false }))
      this.deps.accountChanged(agent, id, false)
      this.deps.changed(this.list())
      return this.require(agent, id)
    })
  }

  // The user's choice to have the day's check-in claimed. Only an account with a token, on a service that has a check-in.
  async setCheckin(agent: AgentKind, id: string, checkin: boolean): Promise<AgentAccount> {
    this.creditsSupported(agent, id)
    return this.serially(async () => {
      const saved = this.find(agent, id)!
      if (checkin && !(agentDescriptor(agent).accountCredits?.checkinEditions ?? []).includes(saved.edition ?? '')) throw new Rejection('account-checkin-unsupported', '这个账号所在的站点没有每日签到')
      if (checkin && this.creditsAuth(agent, id) === null) throw new Rejection('account-credits-missing', '先给这个账号填上令牌，才能自动签到')
      await this.write(this.upsert({ ...saved, checkin }))
      this.deps.changed(this.list())
      return this.require(agent, id)
    })
  }

  // Only a key account of an agent that reads credits takes a token: not another agent's, and not the user's own, which has none.
  private creditsSupported(agent: AgentKind, id: string): void {
    support(agent)
    if (!agentDescriptor(agent).accountCredits || !this.find(agent, id)?.edition) throw new Rejection('account-credits-unsupported', `${agentDescriptor(agent).label} 的这个账号不能填令牌`)
  }

  private async saveKey(agent: AgentKind, id: string, apiKey: string): Promise<void> {
    if (!this.deps.credentials) throw new Rejection('account-key-unsupported', '无法保存 API Key')
    await this.deps.credentials.set(KEY_CREDENTIAL, keyInstance(agent, id), { kind: 'api-key', payload: { apiKey }, account: null, updatedAt: Date.now() })
  }

  async login(agent: AgentKind, id: string): Promise<Terminal> {
    const accounts = support(agent)
    this.require(agent, id)
    const home = this.home(agent, id)
    if (home) await accounts.prepare(home, this.prepared(agent, id))
    return this.signIn(agent, id)
  }

  // Drops an account that was added and never signed in, or signed in as an account another already is
  // (duplicate): its entry, its links and its folder. A duplicate's sign-in is a copy of the other's, so
  // there is no history to archive; its folder only held the copy. Never the user's own account, never one
  // that is otherwise signed in, and never one a conversation is running on.
  private async discard(agent: AgentKind, id: string, duplicate = false): Promise<boolean> {
    if (id === DEFAULT_ACCOUNT) return false
    return this.serially(async () => {
      if (!this.saved.some((each) => each.agent === agent && each.id === id)) return false
      // A check still waiting must not write a name into a slot that is about to go.
      this.checkTokens.delete(key(agent, id))
      if ((this.signedIn.get(key(agent, id)) && !duplicate) || this.activeLogins.has(key(agent, id)) || this.deps.inUse?.(agent, id)) return false
      const home = this.home(agent, id)!
      if (this.active[agent] === id) this.active = Object.fromEntries(Object.entries(this.active).filter(([kind]) => kind !== agent))
      await this.write(this.saved.filter((each) => !(each.agent === agent && each.id === id)))
      for (const name of await readdir(home).catch(() => [])) {
        const entry = path.join(home, name)
        if ((await lstat(entry).catch(() => null))?.isSymbolicLink()) await unlink(entry).catch(() => {})
      }
      await rm(home, { recursive: true, force: true })
      this.signedIn.delete(key(agent, id))
      this.stableIdentities.delete(key(agent, id))
      this.deps.accountChanged(agent, id, true)
      return true
    })
  }

  // The terminal of this account's running sign-in, or null when none runs.
  loginTerminal(agent: AgentKind, id: string): string | null {
    return this.activeLogins.has(key(agent, id)) ? this.loginTerminals.get(key(agent, id)) ?? null : null
  }

  async rename(agent: AgentKind, id: string, label: string | null): Promise<AgentAccount> {
    support(agent)
    return this.serially(async () => {
      const current = this.require(agent, id)
      await this.write(this.upsert({ ...current, label: label || null }))
      return this.require(agent, id)
    })
  }

  // Signs it out, so its keychain item goes too, then drops its folder: its links first, which
  // lead into the user's own folder.
  async remove(agent: AgentKind, id: string): Promise<void> {
    const accounts = support(agent)
    if (id === DEFAULT_ACCOUNT) throw new Rejection('account-default', '本机账号不能删除')
    return this.serially(async () => {
      this.require(agent, id)
      // Whatever a check read before the removal is no longer this slot's to write.
      this.checkTokens.delete(key(agent, id))
      if (this.activeLogins.has(key(agent, id))) throw new Rejection('account-login-running', '该账号正在登录中，请先关闭登录终端后再删除账号')
      if (this.deps.inUse?.(agent, id)) throw new Rejection('account-in-use', '该账号仍有正在执行中的会话，请先停止相关会话后再删除账号')
      await this.deps.releaseIdle?.(agent, id)
      if (this.deps.inUse?.(agent, id)) throw new Rejection('account-in-use', '该账号仍有正在执行中的会话，请先停止相关会话后再删除账号')
      const home = this.home(agent, id)!
      // A key account has nothing signed in to sign out of: its key goes instead.
      if (this.find(agent, id)?.edition) {
        await this.deps.credentials?.delete(KEY_CREDENTIAL, keyInstance(agent, id))
        await this.deps.credentials?.delete(CREDITS_CREDENTIAL, keyInstance(agent, id))
        this.browserSignIns.delete(key(agent, id))
        this.renewalErrors.delete(key(agent, id))
        this.ended.delete(key(agent, id))
      }
      else await agentCliAccess.use(agent, async () => {
        const command = await accounts.authCommand?.('logout', home) ?? { command: agentDescriptor(agent).cli, args: [...accounts.logout] }
        const env = { ...accounts.env(home), ...command.env }
        if (this.deps.signOut) {
          await refreshActiveAgentProxy()
          const proxy = applyActiveAgentProxy(agent, env, command.unsetEnv)
          await this.deps.signOut(command.command, command.args, proxy.env, proxy.unsetEnv)
        } else await runQuietly(agent, command.command, command.args, env, command.unsetEnv)
      })
      await accounts.beforeRemove?.(home)
      const active = { ...this.active }
      if (active[agent] === id) delete active[agent]
      this.active = active
      await this.write(this.saved.filter((each) => !(each.agent === agent && each.id === id)))
      for (const name of await readdir(home).catch(() => [])) {
        const entry = path.join(home, name)
        if ((await lstat(entry)).isSymbolicLink()) await unlink(entry)
      }
      await rm(home, { recursive: true, force: true })
      this.signedIn.delete(key(agent, id))
      this.stableIdentities.delete(key(agent, id))
      this.deps.accountChanged(agent, id, true)
    })
  }

  async activate(agent: AgentKind, id: string): Promise<AgentAccounts> {
    support(agent)
    this.require(agent, id)
    await this.setActive(agent, id)
    return this.list()
  }

  // Takes effect at once, for whatever starts next; the file follows.
  private setActive(agent: AgentKind, id: string): Promise<void> {
    if (this.activeOf(agent) === id) return Promise.resolve()
    this.active = { ...this.active, [agent]: id }
    return this.serially(() => this.write(this.saved))
  }

  async setAutoSwitch(autoSwitch: boolean): Promise<AgentAccounts> {
    return this.serially(async () => {
      this.autoSwitch = autoSwitch
      await this.write(this.saved)
      return this.list()
    })
  }

  // An account ran out: with auto-switch on, the agent moves to the next with quota, unless it has
  // moved off that account already. The account it is on afterwards, or null where it stays.
  switchFrom(agent: AgentKind, spent: string, usage: readonly AgentUsage[], now: number): string | null {
    if (!this.autoSwitch || !accountsSupported(agent)) return null
    const current = this.activeOf(agent)
    if (current !== spent && quotaVerdict(accountUsage(usage, agent, current), now).state !== 'exhausted') return current
    this.spentAt.set(key(agent, spent), now)
    const longestRested = this.list().accounts.slice().sort((a, b) => (this.spentAt.get(key(a.agent, a.id)) ?? 0) - (this.spentAt.get(key(b.agent, b.id)) ?? 0))
    const next = pickAccount(longestRested, usage, agent, spent, now)
    if (!next) return null
    this.setActive(agent, next.id).catch((error: unknown) => console.error('[antumi-core] cannot save the active account', error))
    return next.id
  }

  // A reading came in: an active account found spent moves its agent on, as a limit hit would.
  observeUsage(usage: readonly AgentUsage[], now: number): void {
    if (!this.autoSwitch) return
    for (const agent of AGENT_KINDS.filter(accountsSupported)) {
      const current = this.activeOf(agent)
      if (quotaVerdict(accountUsage(usage, agent, current), now).state === 'exhausted') this.switchFrom(agent, current, usage, now)
    }
  }

  // The plan a reading names, kept for when the account is not being read.
  notePlan(agent: AgentKind, id: string, plan: string | null): void {
    void this.serially(async () => {
      const current = this.find(agent, id)
      if (!current || !plan || current.plan === plan) return
      // Into the record as it stands: a rename or removal made meanwhile is kept, not undone.
      await this.write(this.saved.map((each) => (each.agent === agent && each.id === id ? { ...each, plan } : each)))
    }).catch(() => {})
  }

  // added: this is the sign-in an account was just added for. If it ends without the account signed in (the
  // user closed the terminal or the browser page, or it failed), the account is dropped again rather than left
  // as a name nobody signed in to. Signing in again to an account that exists keeps it whatever happens.
  private async signIn(agent: AgentKind, id: string, added = false): Promise<Terminal> {
    const accounts = support(agent)
    if (this.find(agent, id)?.edition) throw new Rejection('account-key-unsupported', '这个账号用 API Key 登录，请在设置 → 账号里更换 Key')
    const slot = key(agent, id)
    if (this.activeLogins.has(slot)) throw new Rejection('account-login-running', '该账号正在登录中，请先完成或关闭当前登录终端')
    // A check that started before this sign-in must not put the previous owner's name back after it.
    this.checkTokens.delete(slot)
    this.activeLogins.add(slot)
    try {
      const home = this.home(agent, id)
      const name = this.require(agent, id)
      const title = `登录 ${agentDescriptor(agent).label}${name.label ? `（${name.label}）` : ''}`
      const folder = accounts.signInFolder ? path.join(this.root, agent, '.sign-in') : undefined
      if (folder) await mkdir(folder, { recursive: true, mode: 0o700 })
      const { terminal, loginBackend } = await agentCliAccess.use(agent, async () => {
        const command = await accounts.authCommand?.('login', home) ?? { command: agentDescriptor(agent).cli, args: [...accounts.login] }
        const loginBackend = 'backend' in command ? command.backend : undefined
        await refreshActiveAgentProxy()
        const site = name.site && accounts.site ? accounts.site(name.site) : { env: {}, unsetEnv: [] }
        const proxy = applyActiveAgentProxy(agent, { ...(home ? accounts.env(home) : {}), ...site.env, ...command.env }, [...site.unsetEnv, ...(command.unsetEnv ?? [])])
        const terminal = await this.deps.signIn(command, proxy.env, title, agent, folder, proxy.unsetEnv)
        this.loginTerminals.set(slot, terminal.id)
        return { terminal, loginBackend }
      })
      void this.deps.waitForExit(terminal.id).then(async (exitCode) => {
        try {
          if (exitCode === 0) await accounts.afterLogin?.(home, loginBackend).catch((error: unknown) => console.error('[antumi-core] post-login sync failed', error))
          const reading = await this.check(agent, id)
          if (added) {
            const same = this.signedIn.get(key(agent, id)) ? sameSignIn(this.list().accounts, this.require(agent, id), this.signedIn) : null
            // Only a reading that says it is not signed in drops it: one that could not tell (its CLI being
            // updated, a check that failed) may have missed a sign-in that went well.
            if (same || reading === false) {
              this.activeLogins.delete(slot)
              if (await this.discard(agent, id, same !== null)) {
                if (same) this.deps.duplicate?.(agent, same)
                return
              }
            }
          }
          this.deps.accountChanged(agent, id, false)
        } finally {
          this.activeLogins.delete(slot)
          this.loginTerminals.delete(slot)
        }
      }).catch(() => { this.activeLogins.delete(slot); this.loginTerminals.delete(slot) })
      return terminal
    } catch (error) {
      this.activeLogins.delete(slot)
      throw error
    }
  }

  async refresh(agent: AgentKind): Promise<void> {
    await Promise.all(this.list().accounts.filter((account) => account.agent === agent).map((account) => this.check(agent, account.id)))
  }

  // Reads again whether the account is signed in and as whom: what the reading said, or null where
  // it could not tell.
  private async check(agent: AgentKind, id: string, readToken?: object): Promise<boolean | null> {
    if (agentCliAccess.blocked(agent)) return null
    return agentCliAccess.use(agent, () => this.checkIdentity(agent, id, readToken))
  }

  private async checkIdentity(agent: AgentKind, id: string, readToken?: object): Promise<boolean | null> {
    const slot = key(agent, id)
    // Taken before any wait: a check that comes back after a newer one, a sign-in or a removal no
    // longer owns this slot and drops what it read.
    const token = {}
    this.checkTokens.set(slot, token)
    const adapter = adapterOf(agent)
    const home = this.home(agent, id)
    if (adapter.accounts?.checkIdentity) {
      const snapshot = await adapter.accounts.checkIdentity(home).catch(() => null)
      if (snapshot?.signedIn == null) return null
      const { signedIn, identity, email } = snapshot
      return this.serially(async () => {
        const current = this.find(agent, id)
        if (this.checkTokens.get(slot) !== token || !current) return null
        const previous = this.signedIn.get(slot)
        const owner = this.stableIdentities.get(slot)
        const replaced = (previous !== undefined && previous !== signedIn) ||
          (owner !== undefined && identity !== null && owner !== identity)
        this.signedIn.set(slot, signedIn)
        if (!signedIn) this.stableIdentities.delete(slot)
        else if (identity !== null) this.stableIdentities.set(slot, identity)
        if (replaced) this.deps.usageIdentityChanged?.(agent, id, signedIn, readToken)
        if (email && current.email !== email) {
          try {
            await this.write(this.upsert({ ...current, email }))
            return signedIn
          } catch { /* The verified sign-in is still current when saving its display name fails. */ }
        }
        if (previous !== signedIn || replaced) this.deps.changed(this.list())
        return signedIn
      })
    }
    // Unknown keeps what was last known: a failed check is no sign-out.
    const known = this.signedIn.get(slot) ?? false
    const keyed = this.find(agent, id)?.edition
    const reading = keyed ? Boolean(this.deps.credentials?.get(KEY_CREDENTIAL, keyInstance(agent, id))) || this.browserLoginGood(agent, id) : adapter.signedIn ? await adapter.signedIn(home).catch(() => null) : false
    const { email } = await adapter.accounts?.identity(home).catch(() => ({ email: null })) ?? { email: null }
    if (this.checkTokens.get(slot) !== token) return reading
    // The slot may have been removed while the check waited: it must not be put back, nor its
    // sign-in written over the newer state.
    const current = this.find(agent, id)
    if (!current) return reading
    const signedIn = reading ?? known
    const changed = this.signedIn.get(slot) !== signedIn
    this.signedIn.set(slot, signedIn)
    if (email && current.email !== email) {
      await this.serially(async () => {
        if (this.checkTokens.get(slot) !== token) return
        const latest = this.find(agent, id)
        // Only the name changes, into the record as it stands: a rename made meanwhile stays, a
        // record removed meanwhile is not brought back, and the user's own account, never kept
        // before, is kept from now on.
        if (!latest || latest.email === email) return
        await this.write(this.upsert({ ...latest, email }))
      }).catch(() => {})
    } else if (changed) {
      this.deps.changed(this.list())
    }
    return reading
  }

  private find(agent: AgentKind, id: string): Saved | null {
    if (!accountsSupported(agent)) return null
    return this.saved.find((each) => each.agent === agent && each.id === id) ??
      (id === DEFAULT_ACCOUNT ? { id, agent, label: null, email: null, plan: null, createdAt: 0 } : null)
  }

  private require(agent: AgentKind, id: string): AgentAccount {
    if (!this.find(agent, id)) throw new Rejection('account-unknown', '没有这个账号')
    return this.list().accounts.find((each) => each.agent === agent && each.id === id)!
  }

  // The list with this account in, the user's own included once something is kept of it.
  private upsert(account: Saved): Saved[] {
    const known = this.saved.some((each) => each.agent === account.agent && each.id === account.id)
    return known ? this.saved.map((each) => (each.agent === account.agent && each.id === account.id ? account : each)) : [account, ...this.saved]
  }

  private serially<T>(action: () => Promise<T>): Promise<T> {
    const result = this.chain.catch(() => {}).then(action)
    this.chain = result
    return result
  }

  private async write(accounts: Saved[]): Promise<void> {
    await writePrivateJson(this.file, { version: 1, accounts, active: this.active, autoSwitch: this.autoSwitch })
    this.saved = accounts
    this.deps.changed(this.list())
  }
}

function key(agent: AgentKind, id: string): string {
  return `${agent}/${id}`
}

// The CLI's sign-out, which may find nothing to sign out of: whatever it says, the folder goes.
async function runQuietly(agent: AgentKind, command: string, args: readonly string[], env: Record<string, string>, unsetEnv?: readonly string[]): Promise<void> {
  await refreshActiveAgentProxy()
  return new Promise((resolve) => {
    try {
      const launch = planLaunch(command, [...args], process.cwd(), buildActiveAgentChildEnv(agent, env, unsetEnv))
      execFile(launch.file, launch.args, { env: launch.env, timeout: LOGOUT_TIMEOUT_MS, windowsHide: true }, () => resolve())
    } catch {
      resolve()
    }
  })
}
