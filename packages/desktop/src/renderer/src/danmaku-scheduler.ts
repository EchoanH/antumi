import {
  danmakuPersonaKey,
  type AgentKind,
  type DanmakuCorpusEntry,
  type DanmakuEventKind,
  type DanmakuTone,
  type DanmakuVariant,
  type RpcParams,
  type RpcResult,
  type UiLocale
} from '@antumi/protocol'
import { isSettledDanmakuKind, toDanmakuSnapshot, type DanmakuActivity, type DanmakuEvent, type DanmakuJumpTarget } from './danmaku-events'
import { pickDanmakuSkin } from './danmaku-lanes'
import { fillDanmakuLine, LocalDanmakuBank, type DanmakuVoice } from './danmaku-local'
import type { DanmakuDensity, DanmakuItemSkin, DanmakuPreferences } from './danmaku-preferences'
import { t } from './i18n'

export type DanmakuRenderItem = {
  id: string
  text: string
  variant: DanmakuVariant
  tone: DanmakuTone
  skin: DanmakuItemSkin
  // Visual pop accent (0..3) so everyday scrolling lines stay colorful rather than flat.
  popAccent: 0 | 1 | 2 | 3
  spark: boolean
  badge?: string
  agent?: AgentKind
  sourceLabel?: string
  jumpTarget?: DanmakuJumpTarget
  pinned: 'top' | 'bottom' | null
  createdAt: number
}

// What the scheduler reads on every call. reduced: the user asked for less motion, which the
// feature promised costs no model call either.
export type DanmakuContext = {
  prefs: DanmakuPreferences
  locale: UiLocale
  reduced: boolean
}

const MAX_QUEUE_SIZE = 32
const MAX_AI_SNAPSHOTS = 3
const NUDGE_INTERVAL_MS: Record<DanmakuDensity, number> = {
  quiet: 11_000,
  medium: 5_000,
  lively: 2_200,
  flood: 1_050
}
const DRAIN_INTERVAL_MS: Record<DanmakuDensity, number> = {
  quiet: 3_000,
  medium: 1_500,
  lively: 800,
  flood: 420
}
const AI_COOLDOWN_MS = { hybrid: 55_000, ai: 35_000 } as const

// Core counts requests by the clock hour, so once it says the hour is spent, asking again before
// the next one only gets the same answer.
export function nextClockHour(now: number): number {
  const at = new Date(now)
  at.setMinutes(60, 0, 0)
  return at.getTime()
}

export function danmakuVoice(prefs: DanmakuPreferences): DanmakuVoice {
  return { tone: prefs.tone, persona: prefs.tone === 'custom' ? danmakuPersonaKey(prefs.customPrompt) : '' }
}

export type DanmakuSchedulerDeps = {
  requestAi?(params: RpcParams<'danmaku.generate'>): Promise<RpcResult<'danmaku.generate'> | null>
  aiSupported?(): boolean
  // Lines a model wrote arrive after the event that asked for them, so whoever drains the queue
  // may have gone to sleep since.
  onQueued?(): void
  now?: () => number
  random?: () => number
}

// A line waiting its turn, still a template: it is filled from the activity as it is when shown.
type Queued = {
  item: DanmakuRenderItem
  activity?: DanmakuActivity
  recentDone: readonly string[]
}

// Picks what to say and when: built-in and saved lines for free, and now and then a batch written by
// a model, within the user's hourly limit that core keeps.
export class DanmakuScheduler {
  private readonly local = new LocalDanmakuBank()
  private readonly queue: Queued[] = []
  private lastSkin: DanmakuItemSkin | null = null
  private lastAiRequestAt = 0
  private aiBlockedUntil = 0
  private lastEmitAt = 0
  private lastNudgeAt = 0
  private aiBusy = false
  private aiBufferCount = 0
  private popCounter = 0
  private seq = 0

  constructor(private readonly deps: DanmakuSchedulerDeps) {}

  clear(): void {
    this.queue.length = 0
    this.aiBufferCount = 0
  }

  hydrateCorpus(entries: readonly DanmakuCorpusEntry[], replace = false): void {
    if (replace) this.local.replaceSavedCorpus(entries)
    else this.local.mergeSavedCorpus(entries)
  }

  pendingCount(): number {
    return this.queue.length
  }

  handleEvents(events: readonly DanmakuEvent[], running: readonly DanmakuActivity[], ctx: DanmakuContext): void {
    const { prefs, locale } = ctx
    if (!prefs.enabled || prefs.paused) return
    const now = this.now()
    const voice = danmakuVoice(prefs)
    const localLines = prefs.source === 'local' || !this.aiUsable(ctx, now) || (prefs.source === 'hybrid' && this.aiBufferCount === 0)

    for (const event of events) {
      if (isSettledDanmakuKind(event.kind)) {
        const draft = this.local.pick(voice, event.kind, event.activity, locale)
        // A pinned banner with a way there is for work out of sight; what the user is looking at
        // gets a line like any other, only brighter.
        const banner = event.fromBackground
        this.enqueue({
          item: this.buildItem({
            text: draft.template,
            variant: banner ? (event.kind === 'completed' ? 'milestone' : 'alert') : 'highlight',
            tone: prefs.tone,
            skinMode: prefs.skin,
            badge: banner && event.kind === 'completed' ? t('Danmaku.badgeBackgroundDone') : draft.badge,
            spark: banner,
            agent: event.activity.agent,
            sourceLabel: banner ? event.activity.title : undefined,
            jumpTarget: banner ? event.activity.target : undefined,
            pinned: banner ? (event.kind === 'completed' ? 'top' : 'bottom') : null,
            now
          }),
          activity: event.activity,
          recentDone: event.recentDone
        }, true)
      } else if (localLines) {
        const draft = this.local.pick(voice, event.kind, event.activity, locale)
        this.enqueue({
          item: this.buildItem({
            text: draft.template,
            variant: draft.variant,
            tone: prefs.tone,
            skinMode: prefs.skin,
            badge: draft.badge,
            spark: Boolean(draft.spark),
            agent: event.activity.agent,
            sourceLabel: event.fromBackground ? event.activity.title : undefined,
            pinned: null,
            now
          }),
          activity: event.activity,
          recentDone: event.recentDone
        }, false)
      }
    }

    if (events.length > 0) void this.maybeRefillAi(events, running, ctx, now)
  }

  // A banner the caller wrote (what happened while the user was away): shown as it is, no way there.
  pushBanner(text: string, variant: 'milestone' | 'alert', edge: 'top' | 'bottom', ctx: DanmakuContext): void {
    this.enqueue({
      item: this.buildItem({
        text,
        variant,
        tone: ctx.prefs.tone,
        skinMode: ctx.prefs.skin,
        spark: true,
        pinned: edge,
        now: this.now()
      }),
      recentDone: []
    }, true)
  }

  // Called by the drain loop; returns the line to show now, filled.
  tick(
    running: readonly DanmakuActivity[],
    recentDoneFor: (key: string) => string[],
    ctx: DanmakuContext,
    visibleCount: number
  ): DanmakuRenderItem | null {
    const { prefs, locale } = ctx
    if (!prefs.enabled || prefs.paused) return null
    const now = this.now()

    // Banners skip the line: there are only two a side and they do not scroll.
    const pinnedIdx = this.queue.findIndex((entry) => entry.item.pinned !== null)
    if (pinnedIdx >= 0) {
      const [pinned] = this.queue.splice(pinnedIdx, 1)
      return pinned ? this.fill(pinned, running, recentDoneFor, locale) : null
    }

    if (visibleCount >= prefs.maxVisible) return null

    // Keep lively companion flow during active work; accelerate refill when the screen is empty.
    const baseNudgeMs = NUDGE_INTERVAL_MS[prefs.density]
    const effectiveNudgeMs = visibleCount === 0 ? Math.min(baseNudgeMs, 1_800) : baseNudgeMs
    // One that waits for the user is not at work on anything: its banner said so already.
    const working = running.filter((activity) => activity.state === 'running')
    if (this.queue.length === 0 && working.length > 0 && now - this.lastNudgeAt >= effectiveNudgeMs) {
      this.lastNudgeAt = now
      const picked = working[this.seq % working.length]
      if (picked) {
        const recentDone = recentDoneFor(picked.key)
        const draft = this.local.pick(danmakuVoice(prefs), 'nudge', picked, locale)
        this.enqueue({
          item: this.buildItem({
            text: draft.template,
            variant: draft.variant,
            tone: prefs.tone,
            skinMode: prefs.skin,
            badge: draft.badge,
            spark: Boolean(draft.spark),
            agent: picked.agent,
            sourceLabel: !picked.isCurrent ? picked.title : undefined,
            pinned: null,
            now
          }),
          activity: picked,
          recentDone
        }, false)

        if (prefs.source !== 'local') {
          const nudgeEvent: DanmakuEvent = {
            id: `nudge-${now}`,
            kind: 'nudge',
            activity: picked,
            recentDone,
            fromBackground: !picked.isCurrent,
            at: now
          }
          void this.maybeRefillAi([nudgeEvent], running, ctx, now)
        }
      }
    }

    if (this.queue.length === 0) return null
    if (now - this.lastEmitAt < DRAIN_INTERVAL_MS[prefs.density]) return null

    const next = this.queue.shift()
    if (!next) return null
    this.lastEmitAt = now
    if (this.aiBufferCount > 0) this.aiBufferCount -= 1
    return this.fill(next, running, recentDoneFor, locale)
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  // Whether a model may be asked at all now, cooldown aside.
  private aiUsable(ctx: DanmakuContext, now: number): boolean {
    if (ctx.prefs.source === 'local' || ctx.reduced) return false
    if (!this.deps.requestAi || (this.deps.aiSupported && !this.deps.aiSupported())) return false
    return now >= this.aiBlockedUntil
  }

  private fill(entry: Queued, running: readonly DanmakuActivity[], recentDoneFor: (key: string) => string[], locale: UiLocale): DanmakuRenderItem {
    const { activity } = entry
    if (!activity) return entry.item
    const live = running.find((each) => each.key === activity.key) ?? activity
    const done = recentDoneFor(activity.key)
    return { ...entry.item, text: fillDanmakuLine(entry.item.text, live, done.length > 0 ? done : entry.recentDone, locale) }
  }

  private async maybeRefillAi(
    events: readonly DanmakuEvent[],
    running: readonly DanmakuActivity[],
    ctx: DanmakuContext,
    now: number
  ): Promise<void> {
    const { prefs, locale } = ctx
    const requestAi = this.deps.requestAi
    if (!requestAi || prefs.source === 'local' || !this.aiUsable(ctx, now)) return
    if (this.aiBusy || this.aiBufferCount >= 3) return
    if (this.lastAiRequestAt > 0 && now - this.lastAiRequestAt < AI_COOLDOWN_MS[prefs.source]) return

    const selected: { activity: DanmakuActivity; kind: DanmakuEventKind; recentDone: readonly string[] }[] = []
    const seen = new Set<string>()
    for (const ev of events) {
      if (seen.has(ev.activity.key)) continue
      seen.add(ev.activity.key)
      selected.push({ activity: ev.activity, kind: ev.kind, recentDone: ev.recentDone })
      if (selected.length >= MAX_AI_SNAPSHOTS) break
    }
    for (const act of running) {
      if (selected.length >= MAX_AI_SNAPSHOTS) break
      if (seen.has(act.key)) continue
      seen.add(act.key)
      selected.push({ activity: act, kind: 'progress', recentDone: [] })
    }
    if (selected.length === 0) return

    const snapshots = selected.map((entry) => toDanmakuSnapshot(entry.activity, entry.kind, entry.recentDone))
    const primaryConv = selected.find((entry) => entry.activity.conversationId)?.activity.conversationId
    const voice = danmakuVoice(prefs)
    const customPrompt = prefs.tone === 'custom' ? prefs.customPrompt.trim() : ''

    this.aiBusy = true
    this.lastAiRequestAt = now

    try {
      const result = await requestAi({
        tone: prefs.tone,
        ...(customPrompt ? { customPrompt } : {}),
        locale,
        count: 6,
        snapshots,
        hourlyLimit: prefs.hourlyAiLimit,
        ...(prefs.agent ? { agent: prefs.agent } : {}),
        ...(prefs.providerId ? { providerId: prefs.providerId } : {}),
        ...(prefs.model.trim() ? { model: prefs.model.trim() } : {}),
        ...(primaryConv && !prefs.providerId && !prefs.agent ? { conversationId: primaryConv } : {})
      })
      if (!result) return
      if (result.skipped === 'limit') {
        this.aiBlockedUntil = nextClockHour(this.now())
        return
      }
      // 'busy': another window's request is still out; the cooldown already spaces the next try.
      if (result.skipped || result.lines.length === 0) return

      const emittedAt = this.now()
      // Played again later over other work, so kept as written, placeholders and all.
      this.local.mergeSavedCorpus(result.lines.map((line) => ({
        text: line.text,
        variant: line.variant,
        ...(line.badge ? { badge: line.badge } : {}),
        tone: prefs.tone,
        ...(voice.persona ? { persona: voice.persona } : {}),
        kind: selected[line.sourceIndex ?? 0]?.kind,
        locale,
        createdAt: emittedAt
      })))

      for (const line of result.lines) {
        const source = selected[line.sourceIndex ?? 0] ?? selected[0]
        const linked = source?.activity
        this.enqueue({
          item: this.buildItem({
            text: line.text,
            variant: line.variant,
            tone: prefs.tone,
            skinMode: prefs.skin,
            badge: line.badge,
            spark: line.variant === 'spotlight',
            agent: line.variant === 'progress' ? linked?.agent : undefined,
            sourceLabel: linked && !linked.isCurrent ? linked.title : undefined,
            pinned: null,
            now: emittedAt
          }),
          activity: linked,
          recentDone: source?.recentDone ?? []
        }, false)
        this.aiBufferCount += 1
      }
      this.deps.onQueued?.()
    } catch {
      // Silent fallback: local commentary keeps flowing without disturbing the user.
    } finally {
      this.aiBusy = false
    }
  }

  private enqueue(entry: Queued, priority: boolean): void {
    if (priority) this.queue.unshift(entry)
    else this.queue.push(entry)
    while (this.queue.length > MAX_QUEUE_SIZE) {
      const dropIndex = this.queue.findIndex((each) => each.item.pinned === null)
      if (dropIndex >= 0) this.queue.splice(dropIndex, 1)
      else this.queue.pop()
    }
  }

  private buildItem(input: {
    text: string
    variant: DanmakuVariant
    tone: DanmakuTone
    skinMode: DanmakuPreferences['skin']
    badge?: string
    spark: boolean
    agent?: AgentKind
    sourceLabel?: string
    jumpTarget?: DanmakuJumpTarget
    pinned: 'top' | 'bottom' | null
    now: number
  }): DanmakuRenderItem {
    const skin = pickDanmakuSkin(input.skinMode, this.lastSkin, this.deps.random)
    this.lastSkin = skin
    this.popCounter = (this.popCounter + 1) % 4
    const popAccent: 0 | 1 | 2 | 3 = input.variant === 'chatter'
      ? (this.popCounter === 1 ? 1 : this.popCounter === 2 ? 2 : this.popCounter === 3 ? 3 : 0)
      : 0

    return {
      id: `dm-${++this.seq}-${input.now}`,
      text: input.text,
      variant: input.variant,
      tone: input.tone,
      skin,
      popAccent,
      spark: input.spark || (input.variant === 'chatter' && popAccent === 2),
      badge: input.badge,
      agent: input.agent,
      sourceLabel: input.sourceLabel,
      jumpTarget: input.jumpTarget,
      pinned: input.pinned,
      createdAt: input.now
    }
  }
}
