import { randomUUID } from 'node:crypto'
import {
  AutoInvestigationConfig, AutoInvestigationRun, ChatPermissionMode, agentDescriptor, isStartRef, type AgentKind, type ChatItem,
  type SourceTaskDraft, type SourceTaskProposal, type SourceFixInfo, type Task, type UnattendedMode, type AutoInvestigationInfo, type AutoInvestigationSummary, type Conversation, type RpcResult, type SourceIssue, type SourceOutcome
} from '@antumi/protocol'
import type { TaskCreationLink } from './task-store'
import { Rejection } from './rejection'
import { normalizeRepoPath } from './workspace'
import { SourceInvestigationStore, investigationInstance, type InvestigationRun, type InvestigationSettings } from './source-investigation-store'

export type InvestigationSnapshot = {
  provider: string; instance: string; binding: string; scope: string
  issues: readonly SourceIssue[]; handled: ReadonlySet<string>; healthy: boolean; refreshedAt: number
}
type Deps = {
  snapshot(provider: string, instance: string): InvestigationSnapshot | null
  validate(config: AutoInvestigationConfig): Promise<void>
  available(config: AutoInvestigationConfig): string | null
  capacity(config: AutoInvestigationConfig): boolean
  getConversation(id: string): Conversation | null
  idle(id: string): boolean
  receipt(id: string, ref: string): 'submitted' | 'uncertain' | null
  launch(run: InvestigationRun): Promise<void>
  retry(run: InvestigationRun): Promise<void>
  resumeImages?(run: InvestigationRun): Promise<void>
  importedKeys?(provider: string, instance: string, excludeTaskId?: string): ReadonlySet<string>
  investigationTask?(id: string): Task | null
  reportOutcome?(id: string): SourceOutcome | undefined
  finishTask?(id: string, status: 'done' | 'abandoned'): void
  createTask?(proposal: SourceTaskProposal, run: InvestigationRun): Promise<Task>
  // The user going on with a conversation themselves: stops a task core advances there.
  takeoverFix?(id: string): void
  changed(provider: string, instance: string, info: AutoInvestigationInfo, run?: AutoInvestigationRun): void
}
const BACKOFF = [60_000, 5 * 60_000, 15 * 60_000]
const QUEUED = new Set(['queued', 'retry-wait'])
const ACTIVE = new Set(['preparing', 'running'])
const CONNECTION_BLOCKED = new Set(['source-auth-failed', 'source-not-configured', 'source-bad-query', 'source-invalid-settings'])
const READ_ONLY_UNSUPPORTED = 'agent-read-only-unsupported'
const FATAL = new Set(['invalid-configuration', 'source-not-found', 'source-forbidden', 'source-invalid-key', 'source-auth-failed', 'source-bad-query', 'source-not-configured', 'missing-repo', 'agent-unavailable', READ_ONLY_UNSUPPORTED, 'chat-option-invalid', 'model-provider-unavailable'])
// Only an instruction from the user's own chat turn can authorize a repair.
export function repairReply(text: string): 'as-proposed' | 'with-scope' | null {
  const value = text.trim()
  if (/[?？]|[吗么呢][。！!\s]*$/u.test(value)) return null
  const start = /^(?:(?:请|麻烦)?(?:帮我)?(?:直接|现在|可以)?(?:开始修复|确认修复|修复这个(?:问题|缺陷|Bug)|修复它|修一下|(?:就)?按(?:这个|当前|以上)?方案修(?:复)?)|(?:please\s+)?(?:start (?:the )?repair|fix (?:this|it|the issue|the bug))(?=$|[\s,.:;!]))/iu.exec(value)
  const scoped = start ? null : /^(?:(?:请|麻烦|帮我|直接)\s*)*(?:[只仅](?:改|修改|修复)|(?:请|麻烦|帮我|直接)\s*修复)/u.exec(value)
  const prefix = start ?? scoped
  if (!prefix) return null
  const rest = value.slice(prefix[0].length).replace(/^(?:吧|了)?[\s,，.。!！:：;；]*/u, '')
  if (/^(?:如果|的话|吗|是否|会不会|能不能|值不值得|之前|(?:但(?:是)?[，,\s]*)?先(?:等等|别|不)|if\b|whether\b|only if\b|later\b)/iu.test(rest)
    || /(?:的话|是否|会不会|能不能|怎么做|什么影响|的方案是什么)/u.test(rest)) return null
  return rest ? 'with-scope' : start ? 'as-proposed' : null
}

const beginAt = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime() }
const resetAt = (at: number) => { const d = new Date(at); d.setHours(24, 0, 0, 0); return d.getTime() }
export const investigationRef = (id: string) => `auto-investigate:${id}`
// The mode an automatic investigation runs in: the one picked, else where the agent only reads.
export const investigationPermission = (agent: AgentKind, mode: ChatPermissionMode | undefined): ChatPermissionMode =>
  mode ?? agentDescriptor(agent).discussionMode

// A durable discovery ledger and one foreground investigation slot, separate from unattended runs.
export class SourceInvestigationService {
  private timer: ReturnType<typeof setInterval> | undefined
  private ticking: Promise<void> | null = null
  private rerun = false
  private ready = false
  private stopped = false
  private closed = false
  private lastInstance: string | null = null
  private readonly failures = new Map<string, string>()
  private readonly preparing = new Set<string>()
  private readonly imageDownloads = new Set<string>()
  private readonly repairReplies = new Map<string, { ref: string; delivered: boolean; completed: boolean; draftId?: string }>()
  private startConfirmedRepair: ((id: string, draftId: string) => Promise<Task>) | undefined

  setRepairStarter(start: (id: string, draftId: string) => Promise<Task>): void { this.startConfirmedRepair = start }

  beforeUserReply(id: string, text: string, ref: string, startsTurn = true): ((sent: boolean) => void) | undefined {
    if (this.repairReplies.get(id)?.ref === ref) return
    this.cancelRepairReply(id)
    if (!startsTurn) return
    const intent = repairReply(text)
    if (!intent) return
    const task = this.deps.investigationTask?.(id)
    const conversation = this.deps.getConversation(id)
    const run = this.store.run(id)
    if (!task?.sourceInvestigationOnly || run?.conversationId !== id || !conversation || conversation.archivedAt != null || !this.deps.idle(id)) return
    const draft = intent === 'as-proposed' ? this.taskDraft(id) : null
    const request = { ref, delivered: false, completed: false, draftId: draft?.id }
    this.repairReplies.set(id, request)
    return (sent) => {
      if (this.repairReplies.get(id) !== request) return
      if (!sent) this.repairReplies.delete(id)
      else { request.delivered = true; this.changed() }
    }
  }

  cancelRepairReply(id: string): void { this.repairReplies.delete(id) }

  replyTurn(id: string, items: readonly ChatItem[]): void {
    const request = this.repairReplies.get(id)
    if (!request) return
    const turn = items.find((item) => item.kind === 'turn' && item.id === `turn:${request.ref}`)
    if (turn?.kind !== 'turn') return
    if (turn.state === 'completed') request.completed = true
    else this.repairReplies.delete(id)
  }

  private advanceRepairReplies(): void {
    if (!this.startConfirmedRepair) return
    for (const [id, request] of this.repairReplies) {
      if (!request.delivered) continue
      const chat = this.deps.getConversation(id)
      if (!chat || chat.archivedAt != null || !chat.sessionId) {
        this.repairReplies.delete(id)
        continue
      }
      if (!request.completed || !this.deps.idle(id) || this.downloadingImages(id) || this.store.run(id)?.imagesPending) continue
      this.repairReplies.delete(id)
      const draft = this.taskDraft(id)
      if (!draft || draft.id !== request.draftId) continue
      void this.startConfirmedRepair(id, draft.id).catch((error: unknown) => {
        if (this.stopped) return
        const run = this.store.run(id)
        if (run) this.update(run, { reason: 'repair-start-failed', message: error instanceof Error ? error.message : String(error) })
      })
    }
  }
  constructor(readonly store: SourceInvestigationStore, private readonly deps: Deps, private readonly now: () => number = Date.now) {}

  start(): void {
    this.timer = setInterval(() => { void this.tick() }, 60_000)
    this.timer.unref()
  }
  async stop(): Promise<void> {
    if (this.closed) return
    this.suspend()
    await this.ticking
    this.store.close()
    this.closed = true
  }
  suspend(): void {
    this.stopped = true
    clearInterval(this.timer)
  }
  reconciled(): void {
    this.ready = true
    for (const run of this.store.runs()) this.settleTask(run)
    void this.tick()
  }
  info(provider: string, instance: string): AutoInvestigationInfo {
    const setting = this.store.setting(provider, instance)
    const config = setting?.config ?? AutoInvestigationConfig.parse({})
    const { today, queued } = this.store.counts(provider, instance, beginAt(this.now()), resetAt(this.now()))
    let reason = setting?.reason === READ_ONLY_UNSUPPORTED ? null : setting?.reason ?? null
    let message = reason ? setting?.message ?? null : null
    const failure = this.failures.get(investigationInstance(provider, instance))
    if (failure) { reason = 'storage-failed'; message = failure }
    if (!reason && config.enabled && today >= config.dailyLimit) reason = 'daily-limit'
    const summary: AutoInvestigationSummary = {
      baselineReady: setting?.baselineReady ?? false, today,
      queued,
      reason, message, resetsAt: resetAt(this.now()), possiblyTruncated: setting?.possiblyTruncated ?? false
    }
    return { config, summary }
  }
  issue(provider: string, instance: string, key: string): AutoInvestigationRun | undefined {
    const binding = this.store.setting(provider, instance)?.binding
    const run = binding ? this.store.byIssue(binding, key) : null
    return run ? AutoInvestigationRun.parse(run) : undefined
  }
  list(provider: string, instance: string, cursor: string | undefined, limit: number) {
    const runs = this.store.runs(provider, instance)
    const offset = cursor === undefined ? 0 : runs.findIndex((run) => run.id === cursor) + 1
    if (cursor !== undefined && offset === 0) throw new Rejection('invalid-params', 'Invalid investigation cursor')
    const items = runs.slice(offset, offset + limit).map((run) => AutoInvestigationRun.parse(run))
    return { items, nextCursor: offset + items.length < runs.length ? items.at(-1)?.id ?? null : null }
  }
  async save(provider: string, instance: string, config: AutoInvestigationConfig): Promise<void> {
    const previous = this.store.setting(provider, instance)
    // Older clients cannot edit repair policy; saving their investigation fields must keep it.
    if (config.autoFix === undefined && previous?.config.autoFix) config = { ...config, autoFix: previous.config.autoFix }
    if (config.enabled) {
      if (!config.agent) throw new Rejection('invalid-params', '请选择排查 Agent')
      await this.deps.validate(config)
    }
    const cancelled = this.store.transaction(() => {
      this.store.saveSetting({ provider, instance, config, binding: previous?.binding ?? null, scope: previous?.scope ?? null,
        baselineReady: config.enabled && previous?.config.enabled ? previous.baselineReady : false,
        reason: null, message: null, possiblyTruncated: previous?.possiblyTruncated ?? false })
      return config.enabled ? [] : this.cancelPending(provider, instance)
    })
    for (const run of cancelled) this.settleTask(run)
    this.failures.delete(investigationInstance(provider, instance))
    const snapshot = this.deps.snapshot(provider, instance)
    if (config.enabled && snapshot?.healthy) this.accept(snapshot)
    this.announce(provider, instance)
    void this.tick()
  }
  reset(provider: string, instance: string): void {
    const setting = this.store.setting(provider, instance)
    if (!setting) return
    const cancelled = this.store.transaction(() => {
      this.store.saveSetting({ ...setting, baselineReady: false, reason: null, message: null })
      return this.cancelPending(provider, instance)
    })
    for (const run of cancelled) this.settleTask(run)
    this.announce(provider, instance)
  }
  accept(snapshot: InvestigationSnapshot): void {
    const setting = this.store.setting(snapshot.provider, snapshot.instance)
    if (!setting?.config.enabled || !snapshot.healthy) return
    try {
      const cancelled = this.store.transaction(() => {
        const baseline = !setting.baselineReady || setting.binding !== snapshot.binding || setting.scope !== snapshot.scope
        const cancelled = baseline ? this.cancelPending(snapshot.provider, snapshot.instance) : []
        for (const issue of snapshot.issues) {
          if (this.store.seen(snapshot.binding, issue.key)) continue
          const runId = baseline ? undefined : randomUUID()
          this.store.remember(snapshot.binding, issue.key, runId)
          if (baseline) continue
          const skipped = snapshot.handled.has(issue.key)
          const now = this.now()
          this.store.saveRun({ id: runId!, provider: snapshot.provider, instance: snapshot.instance, binding: snapshot.binding,
            scope: snapshot.scope, key: issue.key, title: issue.title, url: issue.url, status: skipped ? 'skipped' : 'queued',
            conversationId: null, config: null, submitted: false, imagesPending: false, aliases: [],
            reason: skipped ? 'already-handled' : null, message: null, attempts: 0, retryAt: null,
            createdAt: now, updatedAt: now, startedAt: null, canRetry: false })
        }
        this.store.saveSetting({ ...setting, binding: snapshot.binding, scope: snapshot.scope, baselineReady: true,
          reason: null, message: null, possiblyTruncated: snapshot.issues.length >= 200 })
        return cancelled
      })
      for (const run of cancelled) this.settleTask(run)
      this.failures.delete(investigationInstance(snapshot.provider, snapshot.instance))
      this.announce(snapshot.provider, snapshot.instance)
      void this.tick()
    } catch (error) {
      this.failures.set(investigationInstance(snapshot.provider, snapshot.instance), error instanceof Error ? error.message : String(error))
      console.error('[antumi-core] automatic investigation discovery failed:', error)
      this.announce(snapshot.provider, snapshot.instance)
    }
  }
  images(id: string, pending: boolean): void {
    if (pending) this.imageDownloads.add(id)
    else this.imageDownloads.delete(id)
    const run = this.store.run(id)
    if (run) this.update(run, { imagesPending: pending })
  }
  preparation(id: string, running: boolean): void {
    if (running) this.preparing.add(id)
    else if (this.preparing.delete(id)) this.changed()
  }
  canonical(id: string, key: string): void {
    const run = this.require(id)
    if (run.key === key || run.aliases.includes(key)) return
    if (this.store.seen(run.binding, key)) throw new Rejection('source-already-investigated', '问题已处理')
    this.store.transaction(() => {
      this.store.remember(run.binding, key, run.id)
      this.store.saveRun({ ...run, aliases: [...run.aliases, key] })
    })
  }
  submitted(id: string): void {
    const run = this.store.run(id)
    if (run && ACTIVE.has(run.status)) this.update(run, { submitted: true, status: 'running', startedAt: run.startedAt ?? this.now() })
    void this.tick()
  }
  created(id: string, at: number): void {
    const run = this.store.run(id)
    if (run && run.startedAt === null) this.update(run, { startedAt: at })
  }
  owns(id: string): boolean {
    const run = this.store.run(id)
    return !!run && ACTIVE.has(run.status)
  }
  // Keep the approval policy of already-started read-only investigations.
  unattended(id: string): { mode?: UnattendedMode; permission: ChatPermissionMode; reads?: 'only' } | null {
    const run = this.store.run(id)
    const config = run?.config
    if (!run || !config?.agent || !(ACTIVE.has(run.status) || (run.status === 'waiting-user' && run.reason === 'user-input'))) return null
    const conversation = this.deps.getConversation(id)
    const selected = ChatPermissionMode.safeParse(conversation?.chatOptions?.permissionMode).data
    if (conversation?.workspaceReadOnly) return { mode: 'acceptEdits', permission: selected ?? agentDescriptor(config.agent).readOnlyMode, reads: 'only' }
    const permission = selected ?? investigationPermission(config.agent, config.permissionMode)
    return permission === 'bypass' ? { mode: 'bypass', permission } : { permission }
  }
  managed(id: string): boolean {
    const run = this.store.run(id)
    return !!run && (ACTIVE.has(run.status) || run.status === 'waiting-user')
  }
  waiting(id: string, reason: string): void {
    const run = this.store.run(id)
    if (run && ACTIVE.has(run.status)) this.update(run, { status: 'waiting-user', reason, canRetry: false })
  }
  pending(id: string): InvestigationRun | null { return this.store.run(id) }
  downloadingImages(id: string): boolean { return this.imageDownloads.has(id) }
  // Only the user going on themselves (their own message, or stopping the agent) ends the run.
  takeover(id: string, reason: 'user-stopped' | null = null): void {
    if (reason === 'user-stopped') this.cancelRepairReply(id)
    this.deps.takeoverFix?.(id)
    const run = this.store.run(id)
    if (run?.conversationId && run.status !== 'handed-over') {
      this.update(run, { status: 'handed-over', reason, message: null, canRetry: false, retryAt: null })
      void this.tick()
    }
  }
  // An answer to what the agent asked, or a retry of its turn, goes on with the run rather than taking it over.
  answered(id: string): void {
    const run = this.store.run(id)
    if (run) this.resume(run, true)
  }
  deleted(id: string): void {
    this.cancelRepairReply(id)
    const run = this.store.run(id)
    if (!run) return
    this.update(run, { status: ACTIVE.has(run.status) || run.status === 'waiting-user' || run.status === 'retry-wait' ? 'cancelled' : run.status,
      conversationId: null, taskDraft: undefined, reason: 'conversation-deleted', retryAt: null, canRetry: false })
    void this.tick()
  }
  failure(id: string, reason: string, message: string): void {
    const run = this.store.run(id)
    if (!run || !ACTIVE.has(run.status)) return
    if (CONNECTION_BLOCKED.has(reason)) {
      const setting = this.store.setting(run.provider, run.instance)
      if (setting) this.store.saveSetting({ ...setting, reason, message })
    }
    const receipt = this.deps.receipt(id, investigationRef(id))
    if (receipt || run.submitted) {
      this.update(run, { status: 'failed', reason: receipt === 'uncertain' ? 'delivery-uncertain' : reason, message, canRetry: false, retryAt: null })
    } else if (reason === 'source-already-investigated') {
      this.update(run, { status: 'skipped', reason: 'already-handled', message, retryAt: null })
    } else if (reason === 'agent-capacity') {
      this.update(run, { status: 'retry-wait', retryAt: this.now(), reason, message })
    } else if (!run.submitted && !FATAL.has(reason) && run.attempts <= BACKOFF.length) {
      this.update(run, { status: 'retry-wait', retryAt: this.now() + BACKOFF[run.attempts - 1]!, reason, message })
    } else {
      this.update(run, { status: 'failed', retryAt: null, reason, message, canRetry: !run.submitted })
    }
    void this.tick()
  }
  retry(id: string): AutoInvestigationRun {
    const run = this.require(id)
    if (this.draftAlreadyLinked(run) || !run.canRetry || run.submitted) throw new Rejection('invalid-params', '请打开会话继续处理')
    const setting = this.store.setting(run.provider, run.instance)
    if (!setting?.config.enabled || !setting.baselineReady || run.binding !== setting.binding || run.scope !== setting.scope) throw new Rejection('source-changed', '请检查来源和自动排查设置')
    this.store.saveSetting({ ...setting, reason: null, message: null })
    const next = this.update(run, { status: 'retry-wait', attempts: 0, retryAt: this.now(), canRetry: false, reason: null, message: null })
    void this.tick()
    return AutoInvestigationRun.parse(next)
  }
  cancel(id: string): AutoInvestigationRun {
    const run = this.require(id)
    if (!QUEUED.has(run.status)) throw new Rejection('invalid-params', '只能取消尚未开始的排查')
    return AutoInvestigationRun.parse(this.update(run, { status: 'cancelled', retryAt: null, canRetry: false }))
  }
  async createTask(id: string, proposal: SourceTaskProposal): Promise<Task> {
    // The agent calling proves it went on, even before its answer's items reached a pass.
    const run = this.resume(this.require(id))
    if (this.draftAlreadyLinked(run)) throw new Rejection('source-already-imported', '这个事项已有任务')
    if (!ACTIVE.has(run.status)) throw new Rejection('invalid-configuration', '这个会话已不是进行中的自动排查，不能新建任务')
    if (!this.store.setting(run.provider, run.instance)?.config.autoFix?.enabled) throw new Rejection('invalid-configuration', '这个来源的自动排查不允许新建任务')
    if (!this.deps.createTask) throw new Rejection('invalid-configuration', '新建任务尚未就绪')
    return this.deps.createTask(proposal, run)
  }
  async proposeTask(id: string, proposal: SourceTaskProposal): Promise<RpcResult<'sources.proposeTask'>> {
    const run = this.require(id)
    const conversation = this.deps.getConversation(id)
    if (conversation?.taskId) throw new Rejection('source-already-imported', '这个会话已成为任务会话')
    if (run.status !== 'handed-over' && run.status !== 'completed' && !this.repairReplies.has(id)) {
      if (!ACTIVE.has(this.resume(run).status) || this.allowsTasks(run.provider, run.instance)) {
        return { kind: 'task', task: await this.createTask(id, proposal) }
      }
    }
    if (run.conversationId !== id || !conversation?.source || conversation.archivedAt != null) throw new Rejection('not-found', '排查会话不存在')
    if (this.draftAlreadyLinked(run)) throw new Rejection('source-already-imported', '这个事项已有任务')
    if (proposal.repos[0]?.reference || proposal.repos.some((repo) => repo.startRef && !isStartRef(repo.startRef))) {
      throw new Rejection('invalid-params', '请指定可写的第一个项目和有效的分支起点')
    }
    const repos = proposal.repos.map((repo) => ({ ...repo, path: normalizeRepoPath(repo.path) }))
    if (new Set(repos.map(({ path }) => path)).size !== repos.length) throw new Rejection('invalid-params', '任务项目重复')
    const taskDraft = { id: randomUUID(), task: { ...proposal, repos } }
    const reply = this.repairReplies.get(id)
    const startsAfterReply = reply && !reply.completed
    if (startsAfterReply) reply.draftId = taskDraft.id
    this.update(run, { taskDraft })
    return startsAfterReply ? { kind: 'draft', startsAfterReply: true } : { kind: 'draft' }
  }

  taskDraft(id: string): SourceTaskDraft | null {
    const run = this.store.run(id)
    return run && (run.status === 'handed-over' || run.status === 'completed') && run.conversationId === id && run.taskDraft && !this.draftAlreadyLinked(run) ? run.taskDraft : null
  }

  private draftAlreadyLinked(run: InvestigationRun): boolean {
    const task = this.deps.investigationTask?.(run.id)
    const imported = this.deps.importedKeys?.(run.provider, run.instance, task?.sourceInvestigationOnly ? task.id : undefined)
    return !!imported && [run.key, ...run.aliases].some((key) => imported.has(key))
  }

  draftLink(id: string, draftId: string): TaskCreationLink {
    return this.store.draftLink(id, draftId)
  }

  draftConsumed(id: string): void {
    const run = this.store.run(id)
    if (run) this.announce(run.provider, run.instance, run)
  }

  allowsTasks(provider: string, instance: string): boolean { return !!this.store.setting(provider, instance)?.config.autoFix?.enabled }
  fixCandidates(): InvestigationRun[] { return this.store.runs() }
  // A task once opened goes on whatever becomes of the investigation, while the source still allows it.
  fixAllowed(run: InvestigationRun): boolean {
    const setting = this.store.setting(run.provider, run.instance)
    const snapshot = this.deps.snapshot(run.provider, run.instance)
    return !!setting?.config.enabled && !!setting.config.autoFix?.enabled && snapshot?.healthy === true && snapshot.binding === run.binding && snapshot.scope === run.scope
  }
  fixChanged(id: string, fix: SourceFixInfo): void {
    const run = this.store.run(id)
    if (run && JSON.stringify(run.fix) !== JSON.stringify(fix)) this.update(run, { fix })
  }
  changed(): void { void this.tick() }
  tick(): Promise<void> {
    if (this.stopped || !this.ready) return Promise.resolve()
    if (this.ticking) { this.rerun = true; return this.ticking }
    const pass = async () => {
      do { this.rerun = false; await this.pass() } while (this.rerun && !this.stopped)
    }
    this.ticking = pass().catch((error: unknown) => console.error('[antumi-core] automatic investigation pass failed:', error))
      .finally(() => { this.ticking = null })
    return this.ticking
  }
  private async pass(): Promise<void> {
    for (const run of this.store.waiting()) this.resume(run)
    for (const run of this.store.active()) this.observe(run)
    this.advanceRepairReplies()
    if (this.store.active().length > 0) return
    if (this.store.uncertain().some((run) => this.deps.getConversation(run.id)?.chat?.turn === 'running')) return
    const settings = this.store.settings().filter((entry) => entry.config.enabled && entry.baselineReady)
    const last = settings.findIndex((entry) => investigationInstance(entry.provider, entry.instance) === this.lastInstance)
    const ordered = [...settings.slice(last + 1), ...settings.slice(0, last + 1)]
    for (const setting of ordered) {
      if (this.stopped) return
      if (this.failures.has(investigationInstance(setting.provider, setting.instance)) || (setting.reason && CONNECTION_BLOCKED.has(setting.reason))) continue
      const snapshot = this.deps.snapshot(setting.provider, setting.instance)
      if (!snapshot?.healthy || snapshot.binding !== setting.binding || snapshot.scope !== setting.scope) continue
      const run = this.store.queued(setting.provider, setting.instance).reverse().find((entry) => entry.retryAt === null || entry.retryAt <= this.now())
      if (!run) continue
      if (run.binding !== snapshot.binding || run.scope !== snapshot.scope || !snapshot.issues.some((issue) => issue.key === run.key || run.aliases.includes(issue.key)) ||
        (!run.conversationId && snapshot.handled.has(run.key))) {
        this.update(run, { status: 'skipped', reason: 'already-handled', retryAt: null }); continue
      }
      const config = run.config ?? setting.config
      const blocked = this.deps.available(config)
      if (blocked) { this.block(setting, blocked); continue }
      if (!this.deps.capacity(config)) { this.block(setting, 'agent-capacity'); continue }
      if (!run.conversationId && this.info(run.provider, run.instance).summary.today >= setting.config.dailyLimit) {
        this.block(setting, 'daily-limit'); continue
      }
      try { await this.deps.validate(config) }
      catch (error) {
        this.store.saveSetting({ ...setting, reason: 'invalid-configuration', message: error instanceof Error ? error.message : String(error) })
        this.announce(setting.provider, setting.instance)
        continue
      }
      const current = this.store.run(run.id)
      const latest = this.store.setting(run.provider, run.instance)
      const connection = this.deps.snapshot(run.provider, run.instance)
      if (this.stopped || !current || !QUEUED.has(current.status) || !latest?.config.enabled || !connection?.healthy ||
        connection.binding !== run.binding || connection.scope !== run.scope) continue
      if (config === setting.config && JSON.stringify(latest.config) !== JSON.stringify(config)) { this.rerun = true; continue }
      this.block(setting, null)
      const next = this.update(run, { status: 'preparing', config, conversationId: run.id, attempts: run.attempts + 1,
        retryAt: null, reason: null, message: null, canRetry: false })
      this.lastInstance = investigationInstance(run.provider, run.instance)
      try {
        if (this.deps.getConversation(run.id)) await this.deps.retry(next)
        else await this.deps.launch(next)
        const current = this.require(run.id)
        const conversation = this.deps.getConversation(run.id)
        if (conversation && current.startedAt === null) this.update(current, { startedAt: conversation.createdAt })
      } catch (error) {
        const current = this.require(run.id)
        if (!this.deps.getConversation(run.id)) this.update(current, { conversationId: null })
        this.failure(run.id, error instanceof Rejection ? error.reason : 'request-failed', error instanceof Error ? error.message : String(error))
      }
      return
    }
  }
  private observe(run: InvestigationRun): void {
    if (this.preparing.has(run.id)) return
    const conversation = this.deps.getConversation(run.id)
    if (!conversation) {
      if (run.startedAt !== null) this.update(run, { status: 'cancelled', reason: 'conversation-deleted' })
      else this.update(run, { status: 'retry-wait', retryAt: this.now() })
      return
    }
    if (run.startedAt === null) run = this.update(run, { startedAt: conversation.createdAt })
    if (conversation.preparing?.error) {
      this.failure(run.id, conversation.preparing.reason ?? 'request-failed', conversation.preparing.error); return
    }
    if (conversation.preparing || conversation.starting) return
    const receipt = this.deps.receipt(run.id, investigationRef(run.id))
    if (receipt === 'uncertain') {
      this.update(run, { status: 'failed', reason: 'delivery-uncertain', canRetry: false }); return
    }
    if (!run.submitted && receipt === 'submitted') run = this.update(run, { submitted: true, status: 'running' })
    if (!run.submitted) {
      this.update(run, { status: 'retry-wait', reason: 'investigation-interrupted', retryAt: this.now() })
      return
    }
    if (conversation.chat?.turn === 'awaiting' || conversation.chat?.request) {
      this.update(run, { status: 'waiting-user', reason: 'user-input', canRetry: false }); return
    }
    if (conversation.sessionId === null) {
      this.update(run, { status: 'failed', reason: 'agent-exited', canRetry: false }); return
    }
    if (run.imagesPending && !this.imageDownloads.has(run.id)) {
      const snapshot = this.deps.snapshot(run.provider, run.instance)
      if (!snapshot?.healthy || snapshot.binding !== run.binding) return
      this.imageDownloads.add(run.id)
      void (this.deps.resumeImages?.(run) ?? Promise.resolve())
        .catch((error: unknown) => console.error('[antumi-core] recovering investigation images failed:', error))
        .finally(() => { this.images(run.id, false); this.changed() })
    }
    if (!run.imagesPending && this.deps.idle(run.id)) this.update(run, { status: 'completed', reason: null })
  }
  // Back to running once nothing waits on the user: a usage limit only when the user retried it.
  // The run must still be the source's to automate; a conversation gone or exited is observe's to settle.
  private resume(run: InvestigationRun, retried = false): InvestigationRun {
    if (run.status !== 'waiting-user' || (run.reason !== 'user-input' && !(retried && run.reason === 'quota-exhausted'))) return run
    const chat = this.deps.getConversation(run.id)?.chat
    const setting = this.store.setting(run.provider, run.instance)
    if (chat?.turn === 'awaiting' || chat?.request || !setting?.config.enabled || setting.binding !== run.binding || setting.scope !== run.scope) return run
    return this.update(run, { status: 'running', reason: null, message: null })
  }
  private block(setting: InvestigationSettings, reason: string | null): void {
    if (setting.reason === reason) return
    this.store.saveSetting({ ...setting, reason, message: null })
    this.announce(setting.provider, setting.instance)
  }
  private require(id: string): InvestigationRun {
    const run = this.store.run(id)
    if (!run) throw new Rejection('not-found', '排查记录不存在')
    return run
  }
  private cancelPending(provider: string, instance: string): InvestigationRun[] {
    const cancelled = this.store.runs(provider, instance).filter((run) => QUEUED.has(run.status))
      .map((run) => ({ ...run, status: 'cancelled' as const, retryAt: null, canRetry: false, updatedAt: this.now() }))
    for (const run of cancelled) this.store.saveRun(run)
    return cancelled
  }

  reportSaved(id: string, outcome: SourceOutcome): void {
    const run = this.store.run(id)
    if (run) this.settleTask(run, outcome)
  }

  private settleTask(run: InvestigationRun, outcome?: SourceOutcome): void {
    if (!['completed', 'failed', 'cancelled', 'skipped'].includes(run.status) || run.taskDraft) return
    const task = this.deps.investigationTask?.(run.id)
    if (!task?.sourceInvestigationOnly || task.status !== 'pending') return
    if (run.status === 'completed') {
      if ((outcome ?? this.deps.reportOutcome?.(run.id)) === 'answered') this.deps.finishTask?.(run.id, 'done')
    } else if (!run.canRetry && run.reason !== 'delivery-uncertain') {
      this.deps.finishTask?.(run.id, 'abandoned')
    }
  }
  private update(run: InvestigationRun, patch: Partial<InvestigationRun>): InvestigationRun {
    const next = { ...run, ...patch, updatedAt: this.now() }
    this.store.saveRun(next)
    if (next.status !== run.status) this.settleTask(next)
    this.announce(run.provider, run.instance, next)
    return next
  }
  private announce(provider: string, instance: string, run?: InvestigationRun): void {
    this.deps.changed(provider, instance, this.info(provider, instance), run ? AutoInvestigationRun.parse(run) : undefined)
  }
}
