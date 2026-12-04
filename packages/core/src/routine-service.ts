import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  AGENT_KINDS,
  agentDescriptor,
  isValidSchedule,
  latestOccurrenceAtOrBefore,
  nextOccurrence,
  rankAgents,
  Routine,
  RoutineConversationMode,
  RoutineSchedule,
  RoutineTarget,
  type AgentKind,
  type AgentUsage,
  type ChatItem,
  type Conversation,
  type RoutineFields,
  type RoutineSummary,
  type ScheduledRun
} from '@antumi/protocol'
import { adapterOf, checkUnattended } from './agents'
import { turnReply } from './chat-items'
import type { ConversationService } from './conversation-service'
import { Rejection } from './rejection'
import type { ScheduleService } from './schedule-service'

const SELECT = `SELECT id, title, enabled, schedule, target, next_run_at AS nextRunAt, last_fired_at AS lastFiredAt,
  conversation_mode AS conversationMode, conversation_id AS conversationId, created_at AS createdAt, updated_at AS updatedAt FROM routines`

type Row = Omit<Routine, 'unread' | 'lastRun'>

export type RoutineDeps = {
  schedules: Pick<ScheduleService,
    'insertRoutineRun' | 'recordSkippedRun' | 'hasBlockingRun' | 'unfinishedRoutineRuns' | 'runsFor' | 'lastRunFor' | 'unreadCount'
    | 'markFinished' | 'markSeen' | 'markConversationSeen' | 'markAllSeen' | 'cancelRoutineRuns' | 'deleteRoutineRuns' | 'runNow' | 'openFor' | 'routineRunForTurn'>
  conversations: Pick<ConversationService, 'get' | 'chatPage' | 'clearRoutine' | 'agentIdle' | 'turnReply' | 'activeTurnRef'>
  usage: { list(): AgentUsage[] }
  emit: (routines: Routine[]) => void
}

// The phone receives a summary of the latest run and fetches the actual results by page.
export function routineSummary({ id, title, enabled, schedule, nextRunAt, conversationMode, conversationId, lastRun }: Routine): RoutineSummary {
  const summary = { id, title, enabled, schedule, nextRunAt, conversationMode, conversationId }
  if (!lastRun) return { ...summary, lastRun: null }
  const { result: _result, ...run } = lastRun
  return { ...summary, lastRun: run }
}

const RESULT_CHARS = 4000

// Makes the scheduled runs for each routine that comes due. Each run has its own message ref,
// even when it shares a conversation with all the others.
export class RoutineService {
  private readonly db: DatabaseSync
  private pending: ReturnType<typeof setTimeout> | null = null

  constructor(
    file: string,
    private readonly deps: RoutineDeps,
    private readonly now: () => number = Date.now
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  // What is to come is read off the schedule again: the clocks, or the zone, may have changed
  // since it was written. What is overdue stays so, for the pass to make up for.
  start(): void {
    const now = this.now()
    for (const routine of this.rows('WHERE enabled = 1 AND (next_run_at IS NULL OR next_run_at > ?)', now)) {
      const next = nextOccurrence(routine.schedule, now)
      if (next !== routine.nextRunAt) this.write(routine.id, { next_run_at: next })
    }
  }

  stop(): void {
    if (this.pending) clearTimeout(this.pending)
    this.db.close()
  }

  list(): Routine[] {
    return this.rows('ORDER BY created_at').map((row) => this.describe(row))
  }

  get(id: string): Routine | null {
    const row = this.rows('WHERE id = ?', id)[0]
    return row ? this.describe(row) : null
  }

  create(fields: RoutineFields): Routine {
    const { title, schedule, target } = this.check(fields)
    const enabled = fields.enabled ?? true
    const conversationMode = fields.conversationMode ?? 'new'
    const id = randomUUID()
    const at = this.now()
    this.db.prepare(`INSERT INTO routines (id, title, enabled, schedule, target, conversation_mode, conversation_id, next_run_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, title, Number(enabled), JSON.stringify(schedule), JSON.stringify(target), conversationMode,
        conversationMode === 'reuse' ? randomUUID() : null, enabled ? nextOccurrence(schedule, at) : null, at, at)
    this.announce()
    return this.found(id)
  }

  // A changed schedule starts over from now; pausing drops the runs still waiting.
  update(id: string, patch: Partial<RoutineFields>): Routine {
    const current = this.found(id)
    const conversationMode = patch.conversationMode ?? current.conversationMode ?? 'new'
    const { title, schedule, target } = this.check({ title: current.title, schedule: current.schedule, target: current.target, ...patch })
    const enabled = patch.enabled ?? current.enabled
    const before = current.target
    // A tracked conversation was launched with these settings; edits to the prompt or time
    // can keep its context. A different workspace or agent configuration starts a new history.
    const sameLaunch = before.agent === target.agent && before.model === target.model && before.effort === target.effort
      && (before.modelProvider ?? null) === (target.modelProvider ?? null)
      && before.projectPaths.length === target.projectPaths.length && before.projectPaths.every((path, index) => path === target.projectPaths[index])
    const conversationId = conversationMode === 'reuse' ? (sameLaunch && current.conversationId) || randomUUID() : null
    const values: Record<string, SQLInputValue> = {
      title, schedule: JSON.stringify(schedule), target: JSON.stringify(target), enabled: Number(enabled),
      conversation_mode: conversationMode, conversation_id: conversationId
    }
    if (patch.schedule !== undefined || patch.enabled !== undefined) values.next_run_at = enabled ? nextOccurrence(schedule, this.now()) : null
    this.write(id, values)
    if (current.enabled && !enabled) this.deps.schedules.cancelRoutineRuns(id, 'routine-paused')
    this.announce()
    return this.found(id)
  }

  conversationDeleted(id: string): void {
    const routine = this.db.prepare('SELECT id FROM routines WHERE conversation_id = ?').get(id)
    if (!routine) return
    this.write(String(routine.id), { conversation_id: randomUUID() })
    this.announce()
  }

  // Its runs and their history go with it; the conversations they opened stay, as the user's own.
  delete(id: string): void {
    this.found(id)
    this.deps.schedules.cancelRoutineRuns(id, 'routine-not-found')
    this.deps.schedules.deleteRoutineRuns(id)
    this.deps.conversations.clearRoutine(id)
    this.db.prepare('DELETE FROM routines WHERE id = ?').run(id)
    this.announce()
  }

  // Starts a run now, not waiting for the schedule, the quota or the agent's other runs; not
  // while a run of it is still at work.
  async runNow(id: string): Promise<ScheduledRun> {
    const routine = this.found(id)
    if (this.previousRunning(routine)) throw new Rejection('previous-running', 'the last run of this routine has not ended')
    const run = this.deps.schedules.insertRoutineRun(routine, this.now(), this.agentFor(routine))
    if (!run) throw new Rejection('schedule-busy', 'a run for this moment already exists')
    this.write(id, { last_fired_at: this.now() })
    return this.deps.schedules.runNow(run.id)
  }

  runs(id: string, before: number | null, limit: number): ScheduledRun[] {
    this.found(id)
    return this.deps.schedules.runsFor(id, before, limit)
  }

  markSeen(runId: string): void {
    this.deps.schedules.markSeen(runId)
  }

  markConversationSeen(id: string): void {
    if (this.deps.schedules.markConversationSeen(id)) this.announce()
  }

  markAllSeen(id: string): void {
    if (this.deps.schedules.markAllSeen(id)) this.announce()
  }

  // Which agent an 'auto' routine's run spends now: the one best spent now (rankAgents), quota
  // about to go unused ahead of quota that keeps. Only an agent whose quota Antumi reads: one paid
  // by whatever provider it is set up with (OpenCode) is picked by name, never by chance.
  pickAgent(routine: Routine): AgentKind {
    if (routine.target.agent !== 'auto') return routine.target.agent
    const usage = this.deps.usage.list()
    // One that says it is signed out has no quota to run on, however long the others wait.
    const signedOut = (agent: AgentKind) => usage.some((reading) => reading.agent === agent && reading.status === 'signed-out')
    const agents = AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.unattended && adapterOf(agent).usage !== undefined && !signedOut(agent))
    return rankAgents(usage, agents, this.now())[0] ?? 'claude'
  }

  // Called at the start of every scheduler pass: settles what ended without saying so, then
  // makes a run for every routine that has come due.
  async pass(): Promise<void> {
    this.reconcile()
    const now = this.now()
    const due = this.rows('WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at', now)
    for (const routine of due) {
      if (!isValidSchedule(routine.schedule)) {
        this.write(routine.id, { enabled: 0, next_run_at: null })
        continue
      }
      const dueAt = latestOccurrenceAtOrBefore(routine.schedule, now) ?? routine.nextRunAt ?? now
      const described = this.describe(routine)
      const agent = this.agentFor(described)
      if (this.previousRunning(described)) this.deps.schedules.recordSkippedRun(described, dueAt, 'previous-running', agent)
      else this.deps.schedules.insertRoutineRun(described, dueAt, agent)
      this.write(routine.id, { next_run_at: nextOccurrence(routine.schedule, now), last_fired_at: now })
    }
    if (due.length > 0) this.announce()
  }

  // A turn that ended in a routine's conversation under a scheduled message's name (the run's
  // own, or a resume's) settles the run, unless it ended on the usage limit, which a resume
  // will carry on from.
  observe(conversationId: string, items: readonly ChatItem[]): void {
    for (const item of items) {
      if (item.kind !== 'turn' || !item.id.startsWith('turn:schedule:')) continue
      const limited = items.some((each) => each.kind === 'usageLimit' && each.id === item.id.replace(/^turn:/, 'limit:'))
      if (limited) continue
      const run = this.deps.schedules.routineRunForTurn(conversationId, item.id)
      if (!run || (run.finishedAt != null && run.outcome !== 'awaiting')) continue
      this.finishTurn(run.id, item, this.deps.conversations.turnReply(conversationId, item))
    }
  }

  // An agent asking is as far as an unattended run gets: the user should look.
  conversationChanged(conversation: Conversation): void {
    if (!conversation.routineId || conversation.chat?.turn !== 'awaiting') return
    const ref = this.deps.conversations.activeTurnRef(conversation.id)
    if (!ref) return
    const run = this.deps.schedules.routineRunForTurn(conversation.id, 'turn:' + ref)
    if (run) this.deps.schedules.markFinished(run.id, 'awaiting', this.now())
  }

  // A run of a routine changed in the scheduler's hands; the routines are read out again, once,
  // after the scheduler is done.
  runChanged(_run: ScheduledRun): void {
    this.announce()
  }

  // Recover turns saved to the log before the run was settled. Mark them lost only if their
  // agent is gone and no resume is coming.
  private reconcile(): void {
    for (const run of this.deps.schedules.unfinishedRoutineRuns()) {
      const conversation = run.conversationId ? this.conversation(run.conversationId) : null
      if (!conversation) {
        this.deps.schedules.markFinished(run.id, 'interrupted', this.now(), 'conversation-not-found')
        continue
      }
      if (conversation.chat && conversation.chat.turn !== 'idle') continue
      if (this.deps.schedules.openFor(conversation.id).some(({ target }) =>
        target.kind === 'resume' || (target.kind === 'conversation' && target.resumes))) continue
      const items = this.deps.conversations.chatPage(conversation.id).items
      const ended = items.findLast((item) => item.kind === 'turn' && item.id.startsWith('turn:schedule:')
        && this.deps.schedules.routineRunForTurn(conversation.id, item.id)?.id === run.id)
      if (ended?.kind === 'turn') this.finishTurn(run.id, ended, turnReply(items, ended))
      else if (!conversation.sessionId) this.deps.schedules.markFinished(run.id, 'interrupted', this.now(), 'agent-lost')
    }
  }

  private finishTurn(id: string, turn: Extract<ChatItem, { kind: 'turn' }>, reply: string): void {
    this.deps.schedules.markFinished(id, turn.state, turn.at, turn.state === 'completed' ? null : turn.error, reply.slice(0, RESULT_CHARS) || null)
  }

  private previousRunning(routine: Routine): boolean {
    if (this.deps.schedules.hasBlockingRun(routine.id)) return true
    const conversation = routine.conversationId ? this.conversation(routine.conversationId) : null
    return Boolean(conversation && (conversation.starting || conversation.chat?.request || (conversation.sessionId && !this.deps.conversations.agentIdle(conversation.id))))
  }

  private agentFor(routine: Routine): AgentKind {
    const conversation = routine.conversationId ? this.conversation(routine.conversationId) : null
    return conversation?.agent ?? this.pickAgent(routine)
  }

  private check(fields: RoutineFields): Pick<RoutineFields, 'title' | 'schedule' | 'target'> {
    const title = fields.title.trim()
    if (!title) throw new Rejection('invalid-params', 'a routine needs a title')
    if (!isValidSchedule(fields.schedule)) throw new Rejection('routine-invalid-schedule', 'the schedule names no time')
    const { target } = fields
    if (target.agent !== 'auto') checkUnattended(target.agent)
    if (!target.text && !target.images?.length) throw new Rejection('routine-no-prompt', 'a routine needs an instruction or images')
    // The agent picked at start chooses its own model.
    const cleaned = target.agent === 'auto' ? { ...target, model: undefined, effort: undefined, modelProvider: undefined } : target
    return { title, schedule: fields.schedule, target: cleaned }
  }

  private describe(row: Row): Routine {
    return { ...row, unread: this.deps.schedules.unreadCount(row.id), lastRun: this.deps.schedules.lastRunFor(row.id) }
  }

  private found(id: string): Routine {
    const routine = this.get(id)
    if (!routine) throw new Rejection('routine-not-found', `no routine ${id}`)
    return routine
  }

  private conversation(id: string): Conversation | null {
    try {
      return this.deps.conversations.get(id)
    } catch {
      return null
    }
  }

  private write(id: string, values: Record<string, SQLInputValue>): void {
    const keys = Object.keys(values)
    this.db.prepare(`UPDATE routines SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((key) => values[key] ?? null), this.now(), id)
  }

  // Once per turn of the event loop: a pass touches many runs, the clients hear of it once.
  private announce(): void {
    if (this.pending) return
    this.pending = setTimeout(() => {
      this.pending = null
      this.deps.emit(this.list())
    }, 0)
    this.pending.unref()
  }

  private rows(where: string, ...values: SQLInputValue[]): Row[] {
    return this.db.prepare(`${SELECT} ${where}`).all(...values).flatMap((raw) => {
      const schedule = RoutineSchedule.safeParse(JSON.parse(String(raw.schedule)))
      const target = RoutineTarget.safeParse(JSON.parse(String(raw.target)))
      if (!schedule.success || !target.success) {
        console.error(`[antumi-core] routine ${String(raw.id)} cannot be read; skipping it`)
        return []
      }
      return [{
        id: String(raw.id), title: String(raw.title), enabled: Boolean(raw.enabled), schedule: schedule.data, target: target.data,
        conversationMode: RoutineConversationMode.parse(raw.conversationMode),
        conversationId: raw.conversationId === null ? null : String(raw.conversationId),
        nextRunAt: raw.nextRunAt === null ? null : Number(raw.nextRunAt), lastFiredAt: raw.lastFiredAt === null ? null : Number(raw.lastFiredAt),
        createdAt: Number(raw.createdAt), updatedAt: Number(raw.updatedAt)
      }]
    })
  }
}
