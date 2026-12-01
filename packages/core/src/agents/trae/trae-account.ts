import { readdir, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { linkShared, type SharedEntry } from '../../agent-account-home'
import { parseJson } from '../../usage-source'
import type { AccountSupport } from '../agent-adapter'
// The user's own folder, as TRAE CLI finds it without Antumi (TRAE_HOME, or ~/.trae).
export function traeDefaultHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.TRAE_HOME || path.join(os.homedir(), '.trae')
}
// Its sign-in lives in cli/auth.json under the home, and so does everything it keeps per
// installation; the account's own folder holds just that sign-in (and its lock), so a switch of
// account is a switch of who it is signed in as and nothing else.
const OWN_CLI = /^(auth\.json|auth\.json\.lock|installation_id)$/
// The user's own folder's top level that is not tied to the sign-in: its config, skills, plugins,
// model providers. Linked, so what the user set up applies on every account.
const SHARED_TOP: readonly string[] = ['traecli.toml', 'skills', 'model-provider', 'plugins', 'hooks', 'AGENTS.md', 'rules']
// Its history and databases, made in the user's folder first so a session opened on one account is
// found on every other, and a switch resumes it.
const HISTORY: readonly SharedEntry[] = [{ name: 'sessions', create: 'dir' }]
async function prepare(home: string): Promise<void> {
  const own = traeDefaultHome()
  await linkShared(home, own, [...HISTORY, ...SHARED_TOP.map((name) => ({ name }))])
  // cli/ keeps the sign-in beside what is shared: it is a folder of the account's own, each of its
  // entries but the sign-in a link to the one in the user's cli/.
  const names = await readdir(path.join(own, 'cli')).catch(() => [])
  const rest = names.filter((name) => !OWN_CLI.test(name) && !/-(wal|shm|journal)$/.test(name) && !/\.lock$/.test(name)).map((name) => ({ name }))
  await linkShared(path.join(home, 'cli'), path.join(own, 'cli'), rest)
}
const Auth = z.object({ trae: z.object({ user_name: z.string().nullish(), user_id: z.string().nullish() }).nullish() })
// The name its sign-in holds, for the account's label. Read only; no token is read.
export function traeIdentity(auth: unknown): { email: string | null } {
  const user = Auth.safeParse(auth).data?.trae
  return { email: user?.user_name?.trim() || null }
}
async function readAuth(home: string | undefined): Promise<unknown> {
  return parseJson(await readFile(path.join(home ?? traeDefaultHome(), 'cli', 'auth.json'), 'utf8').catch(() => null))
}
// Signed in when its auth.json holds a sign-in with a refresh token: a signed-out one has none.
export async function hasTraeCredentials(home?: string): Promise<boolean> {
  const parsed = z.object({ trae: z.object({ refresh_token: z.string().min(1) }).nullish() }).safeParse(await readAuth(home))
  return parsed.success && parsed.data.trae != null
}
// Its sign-in is the enterprise one unless told otherwise: a bare `traecli login` opens the enterprise
// SSO page (console.enterprise.trae.cn), which a personal account cannot sign in at. The personal
// sign-in is behind a feature switch and a flag its --help does not list; the switch is given on the
// command line, so it is for this sign-in alone and nothing is written to the account's traecli.toml.
const PERSONAL_SIGN_IN: readonly string[] = ['--enable', 'personal_user_login', 'login', '--personal']
// Two settings decide where a sign-in goes, and both must name the same site: TRAECLI_LOGIN_URL is the
// page it opens, TRAECLI_ACCOUNT_API_HOST the API it then trades the page's authorization code at. With
// only the first, a trae.ai sign-in succeeds on the page and its code is taken to the China API, which
// refuses it ("token exchange failed with status 400"). The China site (trae.cn) is what both default to.
// The international API host is api-sg-central.trae.ai, the one the trae.ai sign-in itself returns to the
// client (host=...); api.trae.ai has no such endpoint and answers 404.
export const TRAE_SITES: Record<string, { TRAECLI_LOGIN_URL: string; TRAECLI_ACCOUNT_API_HOST: string } | null> = {
  cn: null,
  intl: { TRAECLI_LOGIN_URL: 'https://www.trae.ai', TRAECLI_ACCOUNT_API_HOST: 'https://api-sg-central.trae.ai' }
}
export const traeAccounts: AccountSupport = {
  env: (home) => ({ TRAE_HOME: home }),
  prepare,
  identity: async (home) => traeIdentity(await readAuth(home)),
  login: PERSONAL_SIGN_IN,
  logout: ['logout'],
  site: (site): Record<string, string> => ({ ...TRAE_SITES[site] })
}
