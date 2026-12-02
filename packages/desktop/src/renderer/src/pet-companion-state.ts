import { isHelper, plainTeamMentions, type AgentKind, type AgentProfile, type WorkFailureNotice } from '@antumi/protocol'
import { actionableItems, named, waiting, working, type ActionableItem, type ActionableTarget, type Snapshot } from './attention'
import { popupQueue, type PopupEntry } from './request-popup'
import { petMood } from './pet-mood'
import type { Mood } from './pet-brain'
import { projectName } from './project-names'
import { agentLabel } from './labels'
import { toolLabel } from './chat-tools'

export type CompanionActivityState = 'idle' | 'thinking' | 'tool_running' | 'collaborating' | 'awaiting_approval' | 'awaiting_input' | 'completed' | 'failed'
export type CompanionSessionEntry = {
  conversationId: string; title: string; target: ActionableTarget; agent: AgentKind; agentName: string
  profileId: string | null; projectPath: string | null; projectName: string | null; isTask: boolean
  isSquad: boolean; squadName: string | null; state: CompanionActivityState; activityText: string | null
  toolName: string | null; pendingCount: number; updatedAt: number; unread: boolean
}
export type CompanionSnapshot = Snapshot & {
  agentProfiles?: Readonly<Record<string, AgentProfile>>
  workFailure?: WorkFailureNotice | null
}
export type CompanionSummary = {
  state: CompanionActivityState; mood: Mood; attention: ActionableItem | null; activeCount: number
  waitingCount: number; failedCount: number; unreadCount: number; collaboratingCount: number
  activeTool: string | null; sessions: CompanionSessionEntry[]; pendingQueue: PopupEntry[]
}
const EMPTY_SET: ReadonlySet<string> = new Set()
const priority: Record<CompanionActivityState, number> = { awaiting_approval: 0, awaiting_input: 0, failed: 1, collaborating: 2, tool_running: 2, thinking: 2, completed: 3, idle: 4 }
export function companionMood(state: CompanionActivityState): Mood {
  if (state === 'awaiting_approval' || state === 'awaiting_input') return 'waiting'
  if (state === 'failed') return 'failed'
  if (state === 'completed') return 'review'
  return state === 'idle' ? 'idle' : 'running'
}

export function mergeDesktopPetUnseen(
  mainAlive: boolean,
  hostUnseen: Readonly<Record<string, true>>,
  coreUnseen: Readonly<Record<string, true>>
): Readonly<Record<string, true>> {
  return mainAlive ? hostUnseen : { ...hostUnseen, ...coreUnseen }
}

export function deriveCompanionState(snapshot: CompanionSnapshot, dismissedRequests: ReadonlySet<string> = EMPTY_SET): CompanionSummary {
  const items = actionableItems(snapshot)
  const conversations = Object.values(snapshot.conversations).filter((c) => c.archivedAt == null && !isHelper(c))
  const runs = Object.values(snapshot.squadRuns ?? {})
  const failedConversation = conversations.find((c) => c.id === snapshot.workFailure?.conversationId && !working(c) && !waiting(c) && c.lastTurn?.state !== 'completed')
  const awaitingTasks = new Set(Object.values(snapshot.tasks).filter((task) => task.awaitingInput && task.status !== 'done' && task.status !== 'abandoned').map((task) => task.id))
  const entries = conversations.map((c): CompanionSessionEntry => {
    const run = (c.squadRunId ? snapshot.squadRuns?.[c.squadRunId] : undefined) ?? runs.find((r) => r.leaderConversationId === c.id)
    const task = (c.taskId ? snapshot.tasks[c.taskId] : undefined) ?? (run ? snapshot.tasks[run.taskId] : undefined) ?? Object.values(snapshot.tasks).find((t) => t.conversationId === c.id)
    const label = named(c, snapshot.tasks, snapshot.squadRuns)
    const target: ActionableTarget = task ? { kind: 'task', id: task.id } : label.target.kind === 'task' ? label.target : { kind: 'conversation', id: c.id }
    const request = c.chat?.request
    const unread = Boolean(snapshot.unseen[c.id])
    const crashed = c.sessionId === null && (c.lastExit?.code ?? 0) !== 0 || c === failedConversation
    const active = working(c) || (c.delegation?.open ?? 0) > 0 || run?.state === 'running'
    let state: CompanionActivityState = 'idle'
    let toolName: string | null = null
    let activityText: string | null = null
    if (waiting(c) && request?.kind === 'approval') state = 'awaiting_approval'
    else if (waiting(c) || request?.kind === 'question' || (task && awaitingTasks.has(task.id))) state = 'awaiting_input'
    else if (crashed) state = 'failed'
    else if (active) {
      if (working(c) && c.chat?.doing?.tool) {
        state = 'tool_running'; toolName = toolLabel(c.chat.doing.tool); activityText = c.chat.doing.title || toolName
      } else {
        state = run?.state === 'running' || (c.delegation?.open ?? 0) > 0 ? 'collaborating' : 'thinking'
        activityText = c.chat?.doing?.title ?? null
      }
    } else if (unread || task?.status === 'review') state = 'completed'
    const path = c.projectPaths[0] ?? task?.repos[0]?.path ?? null
    return {
      conversationId: c.id, title: plainTeamMentions(task?.title ?? label.title), target, agent: c.agent,
      agentName: (c.profile ? snapshot.agentProfiles?.[c.profile.id]?.name ?? c.profile.name : null) ?? agentLabel(c.agent), profileId: c.profile?.id ?? null,
      projectPath: path, projectName: path ? projectName(path) : null, isTask: Boolean(task), isSquad: Boolean(run || task?.squadId),
      squadName: run?.squad.name ?? null, state, activityText, toolName,
      pendingCount: request && (waiting(c) || request.kind === 'question') ? request.open : 0,
      updatedAt: c.updatedAt, unread
    }
  })
  const sessions = entries.filter((e) => e.state !== 'idle')
  if (sessions.length < 8) {
    sessions.push(...entries.filter((e) => e.state === 'idle' && !snapshot.conversations[e.conversationId]?.parentConversationId)
      .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.min(4, 8 - sessions.length)))
  }
  sessions.sort((a, b) => priority[a.state] - priority[b.state] || b.updatedAt - a.updatedAt)
  const running = conversations.filter(working)
  const approval = conversations.some((c) => waiting(c) && c.chat?.request?.kind === 'approval')
  const question = conversations.some((c) => waiting(c) || c.chat?.request?.kind === 'question')
  const crashed = conversations.filter((c) => c.sessionId === null && (c.lastExit?.code ?? 0) !== 0 || c === failedConversation)
  const failure = crashed.length > 0
  const collaboration = running.length >= 2 || runs.some((r) => r.state === 'running') || conversations.some((c) => (c.delegation?.open ?? 0) > 0)
  const doingTool = running.find((c) => c.chat?.doing?.tool)?.chat?.doing?.tool
  const tool = doingTool ? toolLabel(doingTool) : null
  const awaitingTask = awaitingTasks.size > 0
  const completed = entries.some((e) => e.unread) || items.some((i) => i.reasons.includes('review'))
  const state: CompanionActivityState = approval ? 'awaiting_approval' : question ? 'awaiting_input' : failure ? 'failed'
    : collaboration ? 'collaborating' : tool ? 'tool_running' : running.length ? 'thinking' : awaitingTask ? 'awaiting_input' : completed ? 'completed' : 'idle'
  const activeCount = conversations.filter((c) => working(c) || (c.delegation?.open ?? 0) > 0 || runs.some((r) => r.state === 'running' && (r.id === c.squadRunId || r.leaderConversationId === c.id))).length
  const waitingTargets = new Set(entries.filter((e) => e.state === 'awaiting_approval' || e.state === 'awaiting_input').map((e) => `${e.target.kind}:${e.target.id}`))
  for (const taskId of awaitingTasks) waitingTargets.add(`task:${taskId}`)
  return { state, mood: companionMood(state), attention: petMood(snapshot).attention,
    activeCount, waitingCount: waitingTargets.size, failedCount: crashed.length,
    unreadCount: entries.filter((e) => e.unread).length, collaboratingCount: collaboration ? activeCount : 0,
    activeTool: tool, sessions, pendingQueue: popupQueue(snapshot, dismissedRequests) }
}
