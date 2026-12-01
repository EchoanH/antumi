import { access } from 'node:fs/promises'
import path from 'node:path'
import { gte } from 'semver'
import type { GitWorkspace } from '@antumi/protocol'
import { git } from './git-changes'
import { execFileAsync } from './hidden-exec'

const WORKTREE_NUL_VERSION = '2.36.0'

// Git before 2.36 only has line records; keep NUL records where paths can contain newlines.
export async function gitWorktreeFields(directory: string): Promise<string[]> {
  const output = await git(directory, ['--version'])
  const version = /^git version (\d+\.\d+\.\d+)/.exec(output)?.[1]
  if (!version) throw new Error(`Unrecognized Git version: ${output.trim()}`)
  const nul = gte(version, WORKTREE_NUL_VERSION)
  const listing = await git(directory, ['worktree', 'list', '--porcelain', ...(nul ? ['-z'] : [])])
  return listing.split(nul ? '\0' : '\n')
}

// Git for Windows prints forward slashes; use the same path representation as the filesystem.
export function worktreeFieldPath(field: string): string | null {
  return field.startsWith('worktree ') && field.length > 9 ? path.normalize(field.slice(9)) : null
}

// Git fails the same way whatever stops it, so only its own words say that it looked and found no
// repository: asked in the C locale, where they are these. A .git that names a repository it cannot
// reach is worded otherwise, and is not this.
const NO_REPOSITORY = /not a git repository \(or any/i

// No git on the machine. Nothing to run is the plain case; on macOS /usr/bin/git is always there,
// and without the developer tools it is a stand-in that says so and asks to install them.
const NO_DEVELOPER_TOOLS = /xcode-select: .*no developer tools were found/i
function gitMissing(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if ('code' in error && error.code === 'ENOENT') return true
  return process.platform === 'darwin' && 'stderr' in error && NO_DEVELOPER_TOOLS.test(String(error.stderr))
}

// The repository's main checkout, which git lists first: the one place every worktree of it leads
// back to, so what is kept per project is found from any of them. null outside a repository, for a
// folder that is gone, and on a machine without git, where no folder is a worktree of anything.
// Anything else that stops git (a repository owned by someone else, one it cannot read, a lock) is
// thrown: the folder may well be in a repository then, and answering null would name it a project
// of its own.
export async function mainCheckout(directory: string): Promise<string | null> {
  if (!await access(directory).then(() => true, () => false)) return null
  try {
    await execFileAsync('git', ['--no-optional-locks', '-C', directory, 'rev-parse', '--git-dir'], { env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' } })
  } catch (error) {
    if (gitMissing(error) || (error instanceof Error && 'stderr' in error && NO_REPOSITORY.test(String(error.stderr)))) return null
    throw error
  }
  for (const field of await gitWorktreeFields(directory)) {
    const worktree = worktreeFieldPath(field)
    if (worktree !== null) return worktree
  }
  return null
}

export async function removeGitWorktree(checkout: string): Promise<void> {
  const output = await git(checkout, ['rev-parse', '--git-common-dir'])
  const common = path.resolve(checkout, output.replace(/\r?\n$/, ''))
  // Git cannot remove its own working directory on Windows. The shared Git directory is outside
  // any linked worktree and still knows it; do not override Git's checks with --force.
  await execFileAsync('git', ['-C', common, '--git-dir=.', 'worktree', 'remove', path.resolve(checkout)])
}

export async function gitWorkspaces(directory: string): Promise<GitWorkspace[]> {
  const fields = await gitWorktreeFields(directory)
  const entries: GitWorkspace[] = []
  let current: GitWorkspace | undefined
  for (const field of fields) {
    const worktree = worktreeFieldPath(field)
    if (worktree !== null) {
      current = { path: worktree, branch: null, detached: false, locked: false, missing: false, conversationIds: [], planning: worktree.split(path.sep).includes('.planning') }
      entries.push(current)
    } else if (current) {
      if (field.startsWith('branch ')) current.branch = field.slice(7).replace(/^refs\/heads\//, '')
      if (field === 'detached') current.detached = true
      if (field === 'locked' || field.startsWith('locked ')) current.locked = true
    }
  }
  await Promise.all(entries.map(async (entry) => { entry.missing = !await access(entry.path).then(() => true, () => false) }))
  return entries
}
