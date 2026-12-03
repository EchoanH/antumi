import type { UiLocale } from '@antumi/protocol'
import { isSettledDanmakuKind, SETTLED_DANMAKU_KINDS, type DanmakuActivity, type DanmakuEvent, type SettledDanmakuKind } from './danmaku-events'
import { t } from './i18n'

// While nothing can be shown (the window is not the one in use, a menu or settings is up), the
// tracker still moves on, so what finished or started waiting would be lost by the time the user is
// back. That is the moment banners are for; the chatter of the steps in between is not worth keeping.

export const MAX_DANMAKU_BACKLOG = 20
const SHOWN_ON_RETURN = 2

export type DanmakuBacklogCounts = Record<SettledDanmakuKind, number>

export type DanmakuBacklogRelease = {
  // Each its own banner, most pressing first.
  shown: DanmakuEvent[]
  // The rest, told in one banner.
  folded: DanmakuBacklogCounts | null
}

export function holdDanmakuEvents(backlog: readonly DanmakuEvent[], events: readonly DanmakuEvent[]): DanmakuEvent[] {
  let next = [...backlog]
  for (const event of events) {
    if (!isSettledDanmakuKind(event.kind)) continue
    next = next.filter((each) => each.activity.key !== event.activity.key)
    next.push(event)
  }
  return next.length > MAX_DANMAKU_BACKLOG ? next.slice(next.length - MAX_DANMAKU_BACKLOG) : next
}

const rank = (event: DanmakuEvent): number => SETTLED_DANMAKU_KINDS.findIndex((kind) => kind === event.kind)

// stateOf: where each activity stands now. One that waited and no longer does was answered elsewhere.
export function releaseDanmakuBacklog(
  backlog: readonly DanmakuEvent[],
  stateOf: (key: string) => DanmakuActivity['state'] | null
): DanmakuBacklogRelease {
  const kept = backlog
    .filter((event) => event.kind !== 'awaiting' || stateOf(event.activity.key) === 'awaiting')
    .map((event, index) => ({ event, index }))
    .sort((a, b) => rank(a.event) - rank(b.event) || b.event.at - a.event.at || b.index - a.index)
    .map(({ event }) => event)
  const shown = kept.slice(0, SHOWN_ON_RETURN)
  const rest = kept.slice(SHOWN_ON_RETURN)
  if (rest.length === 0) return { shown, folded: null }
  const folded: DanmakuBacklogCounts = { awaiting: 0, failed: 0, completed: 0 }
  for (const event of rest) {
    if (isSettledDanmakuKind(event.kind)) folded[event.kind] += 1
  }
  return { shown, folded }
}

export function danmakuBacklogSummary(counts: DanmakuBacklogCounts, locale: UiLocale): { text: string; variant: 'milestone' | 'alert' } {
  const parts = [
    counts.awaiting > 0 ? t('Danmaku.backlogAwaiting', { count: counts.awaiting }) : null,
    counts.failed > 0 ? t('Danmaku.backlogFailed', { count: counts.failed }) : null,
    counts.completed > 0 ? t('Danmaku.backlogCompleted', { count: counts.completed }) : null
  ].filter((part): part is string => part !== null)
  return {
    text: t('Danmaku.backlogSummary', { items: new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts) }),
    variant: counts.awaiting > 0 || counts.failed > 0 ? 'alert' : 'milestone'
  }
}
