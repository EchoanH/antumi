import { randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { AGENT_KINDS, activatedSkillNames, agentDescriptor, skillNameConflicts, skillRepositoryUrl, SkillRepo, SkillRepoId, type AgentKind, type RecommendedSkillRepo, type SkillActivation, type SkillEntry, type SkillRef, type SkillUpdateCheck } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { writeGit } from './git-repository'
import { git, gitBytesOrNull, gitOrNull } from './git-changes'
import { Rejection } from './rejection'
import { buildBundle, MAX_BUNDLE_BYTES, moveDir, removeBundlesOf, reposDir, safeSkillSegments, type SkillBundle, type SkillMaterializer } from './skill-bundle'
import { decodeSkillText, normalizeSkillMarkdown, readPluginManifest, scanSkills, type SkillSource } from './skill-manifest'
import { RECOMMENDED_SKILL_REPOS } from './skills-recommended'
import { skillUpdateChanges } from './skill-update'

const Lock = z.object({ version: z.literal(1), repos: z.array(SkillRepo) })
const README_LIMIT = 16 * 1024
const MAX_METADATA_BYTES = 16 * 1024 * 1024
// A UTF-16 manifest can use twice the bytes it occupies in the bundle.
const MAX_SKILL_MARKDOWN_BYTES = MAX_BUNDLE_BYTES + 4
const skillAgents = () => AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.skills)

type CommitBlob = { sha: string; size: number; executable: boolean }
type CommitTree = { folders: Map<string, string[]>; blobs: Map<string, CommitBlob> }

async function loadCommitTree(dir: string, commit: string): Promise<CommitTree> {
  const listing = await git(dir, ['ls-tree', '-r', '-t', '-l', '-z', commit]).catch(() => {
    throw new Rejection('skills-corrupt', '无法读取技能提交目录')
  })
  const folders = new Map<string, string[]>()
  const blobs = new Map<string, CommitBlob>()
  for (const record of listing.split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const [mode, type, sha, rawSize] = record.slice(0, tab).trim().split(/\s+/)
    const entryPath = record.slice(tab + 1)
    if (!entryPath) continue
    if (mode === '040000' && type === 'tree' && safeSkillSegments(entryPath)) {
      const slash = entryPath.lastIndexOf('/')
      const parent = slash < 0 ? '.' : entryPath.slice(0, slash)
      const name = slash < 0 ? entryPath : entryPath.slice(slash + 1)
      const list = folders.get(parent)
      if (list) list.push(name)
      else folders.set(parent, [name])
    } else if ((mode === '100644' || mode === '100755') && type === 'blob' && sha) {
      // Regular files only: symlink blobs (120000) and submodules (160000) stay out of scans and bundles.
      const size = Number(rawSize)
      if (Number.isSafeInteger(size) && size >= 0) blobs.set(entryPath, { sha, size, executable: mode === '100755' })
    }
  }
  return { folders, blobs }
}

async function readBlob(dir: string, blob: CommitBlob): Promise<Buffer> {
  const bytes = await gitBytesOrNull(dir, ['cat-file', 'blob', blob.sha], Math.max(1, blob.size))
  if (bytes?.byteLength !== blob.size) throw new Rejection('skills-corrupt', '无法读取技能提交内容')
  return bytes
}

// A repository's name from its URL: its owner and name, as a slug.
export function skillRepoId(url: string): string {
  const parts = new URL(url).pathname.split('/').filter(Boolean)
  const slug = parts.slice(-2).join('-').replace(/\.git$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return SkillRepoId.safeParse(slug).success ? slug : 'skills'
}

// Agent Skills installed from git, each pinned at a commit the user moves on purpose, and the
// bundles agents are given from them. Changes run one at a time: an update and a build at once
// must use a stable pin and catalog.
export class SkillsLibrary {
  private repos: SkillRepo[] = []
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly root: string,
    private readonly changed: (repos: readonly SkillRepo[]) => void,
    // Tests install from a local repository; users only over https, which prompts for nothing.
    private readonly options: { allowFileUrls?: boolean; legacySkills?: () => readonly SkillRef[] } = {}
  ) {}

  private get lockFile(): string { return path.join(this.root, 'skills.json') }
  private repoDir(id: string): string { return path.join(reposDir(this.root), id) }

  async load(): Promise<void> {
    try {
      const raw = await readJsonIfExists(this.lockFile)
      const parsed = raw === undefined ? null : Lock.safeParse(raw)
      if (parsed && !parsed.success) console.error(`[antumi-core] ${this.lockFile} is not a skills lock; ignoring it until a skill is installed`)
      this.repos = parsed?.success ? parsed.data.repos : []
      // The lock is authoritative after a process exit between moving HEAD and saving the pin.
      for (const repo of this.repos) {
        const dir = this.repoDir(repo.id)
        if ((await gitOrNull(dir, ['rev-parse', 'HEAD'])) !== repo.commit) {
          await this.pin(dir, repo.commit).catch((error: unknown) => console.error('[antumi-core] cannot restore skill pin:', repo.id, error))
        }
      }
    } catch (error) {
      console.error(`[antumi-core] cannot read ${this.lockFile}:`, error instanceof Error ? error.message : error)
      this.repos = []
    }
  }

  list(): readonly SkillRepo[] { return this.repos }
  recommended(): readonly RecommendedSkillRepo[] { return RECOMMENDED_SKILL_REPOS }

  private serially<T>(action: () => Promise<T>): Promise<T> {
    const result = this.chain.catch(() => {}).then(action)
    this.chain = result
    return result
  }

  private require(id: string): SkillRepo {
    const repo = this.repos.find((each) => each.id === id)
    if (!repo) throw new Rejection('skills-unknown', '没有这个技能仓库')
    return repo
  }

  private async save(repos: SkillRepo[]): Promise<void> {
    await writePrivateJson(this.lockFile, { version: 1, repos })
    this.repos = repos
    try { this.changed(repos) } catch (error) { console.error('[antumi-core] skills notification failed:', error) }
  }

  private checkUrl(url: string): string {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Rejection('skills-invalid-url', '不是有效的地址')
    }
    const allowed = parsed.protocol === 'https:' || (this.options.allowFileUrls && parsed.protocol === 'file:')
    if (!allowed || /\s/.test(url) || url.startsWith('-')) throw new Rejection('skills-invalid-url', '只接受 https:// 地址')
    return skillRepositoryUrl(parsed.href)
  }

  private async pin(dir: string, commit: string): Promise<void> {
    await writeGit(dir, ['update-ref', '--no-deref', 'HEAD', commit])
  }

  // Clones at the repository's head and pins it there; a repository with no usable skill is not kept.
  install(rawUrl: string): Promise<SkillRepo> {
    return this.serially(async () => {
      const url = this.checkUrl(rawUrl)
      if (this.repos.some((repo) => skillRepositoryUrl(repo.url) === url)) throw new Rejection('skills-already-installed', '这个仓库已经安装')
      const base = skillRepoId(url)
      let id = base
      for (let n = 2; this.repos.some((repo) => repo.id === id); n++) id = `${base}-${n}`
      await mkdir(reposDir(this.root), { recursive: true, mode: 0o700 })
      const tmp = path.join(reposDir(this.root), `.tmp-${randomBytes(4).toString('hex')}`)
      try {
        // Checking out even once can run host-configured smudge filters before scanning.
        await writeGit(reposDir(this.root), ['clone', '--quiet', '--no-checkout', '--no-tags', '--no-recurse-submodules', '--', url, tmp])
        const commit = await writeGit(tmp, ['rev-parse', 'HEAD'])
        await this.pin(tmp, commit)
        const source = this.commitSource(tmp, commit)
        const skills = await scanSkills(source)
        this.requireUsable(skills)
        const plugin = await readPluginManifest(source)
        await rm(this.repoDir(id), { recursive: true, force: true })
        await moveDir(tmp, this.repoDir(id))
        const now = Date.now()
        const repo: SkillRepo = { id, url, commit, previousCommit: null, installedAt: now, updatedAt: now, plugin, skills, activation: { mode: 'selected', skills: [], agents: null } }
        try { await this.save([...this.repos, repo]) }
        catch (error) { await rm(this.repoDir(id), { recursive: true, force: true }); throw error }
        return repo
      } catch (error) {
        await rm(tmp, { recursive: true, force: true })
        throw error
      }
    })
  }

  private requireUsable(skills: readonly SkillEntry[]): void {
    if (skills.some((skill) => skill.problem === null)) return
    const problems = skills.filter((skill) => skill.problem !== null).slice(0, 3).map((skill) => `${skill.dir}：${skill.problem}`)
    throw new Rejection('skills-none-found', problems.length > 0
      ? `仓库里没有可用的技能（${problems.join('；')}）`
      : '仓库里没有找到 SKILL.md（已扫描技能目录、根目录和各级子目录）')
  }

  private requireNoConflicts(repos: readonly SkillRepo[], id: string): void {
    const fallback = this.options.legacySkills?.() ?? []
    const effective = repos.map((repo) => repo.activation ? repo : { ...repo, activation: { mode: 'selected' as const, skills: activatedSkillNames(repo, fallback), agents: null } })
    const conflicts = skillNameConflicts(effective, skillAgents()).filter((conflict) => conflict.repos.includes(id))
    if (conflicts.length) throw new Rejection('skills-name-conflict', conflicts.slice(0, 5).map((conflict) => `${conflict.name} · ${agentDescriptor(conflict.agent).label}：${conflict.repos.join('、')}`).join('；'))
  }

  setActivation(id: string, input: SkillActivation): Promise<SkillRepo> {
    return this.serially(async () => {
      const repo = this.require(id)
      const skills = [...new Set(input.skills)]
      if (skills.some((name) => !repo.skills.some((skill) => skill.name === name && skill.problem === null))) throw new Rejection('skills-invalid-selection', '所选技能已不存在或不可用，请重新选择')
      if (input.agents?.some((agent) => !agentDescriptor(agent).capabilities.skills)) throw new Rejection('skills-invalid-selection', '所选 Agent 暂不支持技能')
      const activation: SkillActivation = { ...input, skills, agents: input.agents === null ? null : [...new Set(input.agents)] }
      const saved = { ...repo, activation }
      const repos = this.repos.map((each) => each.id === id ? saved : each)
      this.requireNoConflicts(repos, id)
      await this.save(repos)
      return saved
    })
  }

  readme(id: string): Promise<string | null> {
    return this.serially(async () => {
      const repo = this.require(id)
      const text = await this.commitSource(this.repoDir(id), repo.commit).read('README.md')
      return text?.slice(0, README_LIMIT) ?? null
    })
  }

  // What the remote's head holds now, read out of git without moving the working tree.
  checkUpdate(id: string): Promise<SkillUpdateCheck> {
    return this.serially(async () => {
      const repo = this.require(id)
      const dir = this.repoDir(repo.id)
      await writeGit(dir, ['fetch', '--quiet', '--no-tags', 'origin', 'HEAD'])
      const latest = await writeGit(dir, ['rev-parse', 'FETCH_HEAD'])
      const behind = Number(await writeGit(dir, ['rev-list', '--count', `${repo.commit}..${latest}`]))
      const skills = await scanSkills(this.commitSource(dir, latest))
      const files = (await writeGit(dir, ['diff', '--name-only', '-z', repo.commit, latest, '--'])).split('\0').filter(Boolean)
      return { id: repo.id, current: repo.commit, latest, behind, skills, changes: skillUpdateChanges(repo.skills, skills, files) }
    })
  }

  private commitSource(dir: string, commit: string): SkillSource {
    let loaded: Promise<CommitTree> | undefined
    const tree = () => (loaded ??= loadCommitTree(dir, commit))
    return {
      folders: async (parent) => (await tree()).folders.get(parent) ?? [],
      read: async (file) => {
        const blob = (await tree()).blobs.get(file)
        const limit = path.posix.basename(file) === 'SKILL.md' ? MAX_SKILL_MARKDOWN_BYTES : MAX_METADATA_BYTES
        if (!blob || blob.size > limit) return null
        return decodeSkillText(await readBlob(dir, blob))
      }
    }
  }

  // Bundles are materialized directly from the pinned commit so host smudge/encryption filters or
  // modified working-tree checkouts cannot diverge from the commit scanSkills verified.
  private commitMaterializer(): SkillMaterializer {
    const trees = new Map<string, Promise<CommitTree>>()
    return async (repo, skill, targets, budget) => {
      if (!safeSkillSegments(skill.dir) || !safeSkillSegments(skill.name)) throw new Rejection('skills-invalid-dir', '技能目录无效')
      const dir = this.repoDir(repo.id)
      const key = `${repo.id}@${repo.commit}`
      let pending = trees.get(key)
      if (!pending) {
        pending = loadCommitTree(dir, repo.commit)
        trees.set(key, pending)
      }
      const tree = await pending
      const prefix = skill.dir === '.' ? '' : `${skill.dir}/`
      const files: Array<[string, CommitBlob]> = []
      for (const [entryPath, blob] of tree.blobs) {
        if (prefix && !entryPath.startsWith(prefix)) continue
        const rel = prefix ? entryPath.slice(prefix.length) : entryPath
        if (!safeSkillSegments(rel)) throw new Rejection('skills-invalid-dir', `技能文件路径无效：${rel}`)
        files.push([rel, blob])
      }
      if (!files.some(([rel]) => rel === 'SKILL.md')) throw new Rejection('skills-corrupt', '技能缺少已提交的 SKILL.md')
      for (const target of targets) await mkdir(target, { recursive: true })
      for (const [rel, blob] of files) {
        const maxInput = rel === 'SKILL.md' ? MAX_SKILL_MARKDOWN_BYTES : Math.floor(budget.left / targets.length)
        if (blob.size > maxInput) throw new Rejection('skills-too-large', '技能文件过大')
        const raw = await readBlob(dir, blob)
        const out = rel === 'SKILL.md' ? Buffer.from(normalizeSkillMarkdown(raw), 'utf8') : raw
        if (out.byteLength * targets.length > budget.left) throw new Rejection('skills-too-large', '技能文件过大')
        for (const target of targets) {
          budget.left -= out.byteLength
          const dest = path.join(target, ...rel.split('/'))
          await mkdir(path.dirname(dest), { recursive: true })
          // On case-insensitive filesystems two Git paths can resolve to the same file.
          await writeFile(dest, out, { flag: 'wx', mode: blob.executable ? 0o755 : 0o666 })
        }
      }
    }
  }

  // Moves the pin to the commit the user saw; the one left is kept for a rollback.
  update(id: string, commit: string, allowUnavailable = false): Promise<SkillRepo> {
    return this.serially(() => this.moveTo(id, commit, false, allowUnavailable))
  }

  rollback(id: string): Promise<SkillRepo> {
    return this.serially(async () => {
      const repo = this.require(id)
      if (!repo.previousCommit) throw new Rejection('skills-nothing-to-rollback', '没有可回退的版本')
      // The rollback itself can be undone the same way.
      return this.moveTo(id, repo.previousCommit, true, false)
    })
  }

  private async moveTo(id: string, commit: string, rollback: boolean, allowUnavailable: boolean): Promise<SkillRepo> {
    const repo = this.require(id)
    const dir = this.repoDir(repo.id)
    await writeGit(dir, ['cat-file', '-e', `${commit}^{commit}`]).catch(() => { throw new Rejection('skills-bad-commit', '仓库里没有这个提交，请重新检查更新') })
    const source = this.commitSource(dir, commit)
    const skills = await scanSkills(source)
    this.requireUsable(skills)
    let activation = rollback && repo.previousActivation !== undefined ? repo.previousActivation ?? undefined : repo.activation
    const unavailable = activatedSkillNames(repo, this.options.legacySkills?.() ?? []).filter((name) => !skills.some((skill) => skill.name === name && skill.problem === null))
    if (!rollback && !allowUnavailable && unavailable.length) throw new Rejection('skills-update-confirmation', unavailable.join('、'))
    if (activation) activation = { ...activation, skills: activation.skills.filter((name) => skills.some((skill) => skill.name === name && skill.problem === null)) }
    const moved: SkillRepo = { ...repo, commit, previousCommit: repo.commit, previousActivation: repo.activation ?? null, activation, updatedAt: Date.now(), plugin: await readPluginManifest(source), skills }
    const repos = this.repos.map((each) => each.id === id ? moved : each)
    this.requireNoConflicts(repos, id)
    try {
      await this.pin(dir, commit)
      await this.save(repos)
    } catch (error) {
      await this.pin(dir, repo.commit)
      throw error
    }
    return moved
  }

  remove(id: string): Promise<void> {
    return this.serially(async () => {
      const repo = this.require(id)
      await rm(this.repoDir(repo.id), { recursive: true, force: true })
      await removeBundlesOf(this.root, repo.id)
      await this.save(this.repos.filter((each) => each.id !== id))
    })
  }

  // The folder to give an agent for these skills; null where none of them is installed.
  bundleFor(refs: readonly SkillRef[]): Promise<SkillBundle | null> {
    return this.serially(async () => {
      await mkdir(path.join(this.root, 'bundles'), { recursive: true, mode: 0o700 })
      return buildBundle(this.root, this.repos, refs, this.commitMaterializer())
    })
  }

  bundleForAgent(agent: AgentKind): Promise<SkillBundle | null> {
    return this.serially(async () => {
      if (!agentDescriptor(agent).capabilities.skills) return null
      const fallback = this.options.legacySkills?.() ?? []
      const selected = this.repos.flatMap((repo) => {
        if (repo.activation?.agents && !repo.activation.agents.includes(agent)) return []
        return activatedSkillNames(repo, fallback).map((skill) => ({ repo: repo.id, skill }))
      })
      // A damaged or hand-edited lock must not make every unrelated skill disappear at launch.
      const counts = new Map<string, number>()
      for (const ref of selected) counts.set(ref.skill, (counts.get(ref.skill) ?? 0) + 1)
      const refs = selected.filter((ref) => counts.get(ref.skill) === 1)
      if (refs.length !== selected.length) console.error('[antumi-core] skipped conflicting skill names for', agent)
      await mkdir(path.join(this.root, 'bundles'), { recursive: true, mode: 0o700 })
      return buildBundle(this.root, this.repos, refs, this.commitMaterializer())
    })
  }
}
