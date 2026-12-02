import { conversationAlert, isHelper, plainTeamMentions } from '@antumi/protocol'
import { named, waiting, type ActionableTarget } from './attention'
import type { CompanionSnapshot } from './pet-companion-state'
import { agentLabel } from './labels'
import { toolLabel } from './chat-tools'
import { t } from './i18n'

export type PetEventKind = 'permission' | 'awaiting_input' | 'completed' | 'failed'
export type PetNoticeEvent = {
  id: string; dedupeKey: string; kind: PetEventKind; title: string; body: string
  target: ActionableTarget; conversationId: string | null; createdAt: number
}
export type PetEventOptions = { dnd: boolean; notifyEvents: boolean; permissionBubbleActive: boolean; now?: number }

export class PetEventTracker {
  private seen = new Map<string, number>()
  private prev: CompanionSnapshot | null = null

  private record(key: string, now: number): boolean {
    if (this.seen.has(key)) return false
    this.seen.set(key, now)
    while (this.seen.size > 500) {
      const oldest = this.seen.keys().next().value
      if (oldest !== undefined) this.seen.delete(oldest)
    }
    return true
  }

  update(next: CompanionSnapshot, options: PetEventOptions): PetNoticeEvent[] {
    const now = options.now ?? Date.now()
    const previous = this.prev
    this.prev = next
    if (!previous) {
      for (const c of Object.values(next.conversations)) {
        const r = c.chat?.request
        if (r) this.record(`request:${c.id}:${r.requestId}:${r.open}`, now)
      }
      if (next.workFailure) this.record(`workFailure:${next.workFailure.id}`, now)
      return []
    }
    const events: PetNoticeEvent[] = []
    const emit = (kind: PetEventKind, key: string, conversationId: string | null, title: string, agent: string, target: ActionableTarget, detail = '', suppress = false) => {
      if (!this.record(key, now) || options.dnd || !options.notifyEvents || suppress) return
      const titles = { permission: 'Pet.eventPermissionTitle', awaiting_input: 'Pet.eventAwaitingInputTitle', completed: 'Pet.eventCompletedTitle', failed: 'Pet.eventFailedTitle' } as const
      const bodies = { permission: 'Pet.eventPermissionBody', awaiting_input: 'Pet.eventAwaitingInputBody', completed: 'Pet.eventCompletedBody', failed: 'Pet.eventFailedBody' } as const
      events.push({ id: key, dedupeKey: key, kind, title: t(titles[kind], { title }), body: t(bodies[kind], { agent, detail }), target, conversationId, createdAt: now })
    }
    for (const c of Object.values(next.conversations)) {
      if (c.archivedAt != null || isHelper(c)) continue
      const before = previous.conversations[c.id]
      const label = named(c, next.tasks, next.squadRuns)
      const target: ActionableTarget = label.target.kind === 'task' ? label.target : { kind: 'conversation', id: c.id }
      const title = plainTeamMentions(label.title)
      const agent = agentLabel(c.agent)
      const r = c.chat?.request
      const was = before?.chat?.request
      if (r && (r.requestId !== was?.requestId || r.open !== was?.open || waiting(c) && before && !waiting(before))) {
        const key = `request:${c.id}:${r.requestId}:${r.open}`
        if (waiting(c) && r.kind === 'approval') emit('permission', key, c.id, title, agent, target, r.title || (r.tool ? toolLabel(r.tool) : ''), options.permissionBubbleActive)
        else if (r.kind === 'question') emit('awaiting_input', key, c.id, title, agent, target, '', options.permissionBubbleActive && waiting(c) && !r.async)
      }
      const alert = conversationAlert(before, c, (id) => Boolean(next.tasks[id]?.squadId))
      if (alert === 'crashed') emit('failed', `crash:${c.id}:${c.lastExit?.at ?? c.updatedAt}`, c.id, title, agent, target)
      if (alert === 'finished') emit('completed', `turn:${c.id}:${c.lastTurn?.stageId ?? 's'}:${c.lastTurn?.id ?? c.updatedAt}`, c.id, title, agent, target)
      if (alert === 'finishedAsking' && !(r && r.kind === 'question' && (r.requestId !== was?.requestId || r.open !== was?.open))) {
        emit('awaiting_input', `turn-ask:${c.id}:${c.lastTurn?.stageId ?? 's'}:${c.lastTurn?.id ?? c.updatedAt}`, c.id, title, agent, target)
      }
    }
    const failure = next.workFailure
    if (failure && failure.id !== previous.workFailure?.id) {
      const c = next.conversations[failure.conversationId]
      const label = c ? named(c, next.tasks, next.squadRuns) : null
      const target: ActionableTarget = label?.target.kind === 'task' ? label.target : { kind: 'conversation', id: failure.conversationId }
      emit('failed', `workFailure:${failure.id}`, failure.conversationId, plainTeamMentions(label?.title ?? 'Antumi'), c ? agentLabel(c.agent) : 'Antumi', target)
    }
    for (const task of Object.values(next.tasks)) {
      if (task.squadId && task.status === 'review' && previous.tasks[task.id]?.status === 'running') {
        emit('completed', `task-review:${task.id}:${task.updatedAt}`, task.conversationId, plainTeamMentions(task.title), task.agent ? agentLabel(task.agent) : 'Antumi', { kind: 'task', id: task.id })
      }
    }
    return events
  }

  reset(): void { this.prev = null; this.seen.clear() }
}
