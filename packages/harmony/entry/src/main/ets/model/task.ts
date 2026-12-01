import { flagOf, numberOf, recordOrNull, recordsOf, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonValue } from '../link/json'
import { agentName, folderName } from './conversation'

// A task on the computer's board (protocol's task.ts), with the rules a phone acts by: which
// moves the user may make by hand, and how and whether a pending task starts.

export const TASK_STATUSES = ['pending', 'running', 'review', 'done', 'abandoned']

export interface Task {
  id: string
  title: string
  details: string
  // pending, running, review, done or abandoned
  status: string
  repos: string[]
  dependsOn: string[]
  agent: string | null
  squadId: string | null
  conversationId: string | null
  sourceInvestigationConversationId?: string | null
  sourceInvestigationOnly?: boolean
  // The mode the task keeps for its start; null plans first.
  permissionMode: string | null
  updatedAt: number
}

export function parseTask(value: JsonValue | undefined): Task | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  if (id === null) return null
  const status = textOf(record['status'], 'pending')
  const launch = recordOrNull(record['launch'])
  const repos: string[] = []
  for (const repo of recordsOf(record['repos'])) {
    const path = textOrNull(repo['path'])
    if (path !== null) repos.push(path)
  }
  return {
    id: id,
    title: textOf(record['title'], ''),
    details: textOf(record['details'], ''),
    status: TASK_STATUSES.indexOf(status) >= 0 ? status : 'pending',
    repos: repos,
    dependsOn: textsOf(record['dependsOn']),
    agent: textOrNull(record['agent']),
    squadId: textOrNull(record['squadId']),
    conversationId: textOrNull(record['conversationId']),
    ...(record['sourceInvestigationConversationId'] !== undefined ? { sourceInvestigationConversationId: textOrNull(record['sourceInvestigationConversationId']) } : {}),
    ...(record['sourceInvestigationOnly'] !== undefined ? { sourceInvestigationOnly: flagOf(record['sourceInvestigationOnly']) } : {}),
    permissionMode: launch === null ? null : textOrNull(launch['permissionMode']),
    updatedAt: numberOf(record['updatedAt'], 0)
  }
}

// Only ever to done, from any status but done and abandoned (protocol's manualMoves).
export function canMarkDone(task: Task): boolean {
  return task.status === 'pending' || task.status === 'running' || task.status === 'review'
}

export function canCancel(task: Task): boolean {
  return task.status !== 'done' && task.status !== 'abandoned'
}

function dependencies(task: Task, tasks: Map<string, Task>): Task[] {
  const out: Task[] = []
  for (const id of task.dependsOn) {
    const found = tasks.get(id)
    if (found !== undefined) out.push(found)
  }
  return out
}

// Only an accepted dependency counts: one under review may have failed.
function onlyPlans(task: Task, tasks: Map<string, Task>): boolean {
  return !dependencies(task, tasks).every((each: Task) => each.status === 'done')
}

// Why a task does not start here, or null when it does (protocol's checkStart).
// not-pending · missing-repo · missing-agent · dependencies-unfinished · planning
export function startBlocker(task: Task, tasks: Map<string, Task>): string | null {
  if (task.status !== 'pending') return 'not-pending'
  if (task.sourceInvestigationOnly || task.repos.length === 0) return 'missing-repo'
  if (task.agent === null) return 'missing-agent'
  if (task.squadId !== null && onlyPlans(task, tasks)) return 'dependencies-unfinished'
  return task.conversationId !== null && onlyPlans(task, tasks) ? 'planning' : null
}

// The mode a start runs in, as the computer's start button: the one the task keeps, planning when
// it keeps none, and planning while what it builds on is unfinished.
export function startMode(task: Task, tasks: Map<string, Task>): string {
  const wanted = task.permissionMode ?? 'plan'
  return wanted !== 'plan' && onlyPlans(task, tasks) ? 'plan' : wanted
}

export function taskWhere(task: Task): string {
  const parts: string[] = []
  if (task.agent !== null) parts.push(agentName(task.agent))
  for (const repo of task.repos) parts.push(folderName(repo))
  return parts.join(' · ')
}
