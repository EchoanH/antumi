import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_DANMAKU_HOURLY_REQUESTS } from '@antumi/protocol'
import type { DanmakuActivity, DanmakuEvent } from './danmaku-events'
import { DEFAULT_DANMAKU_PREFERENCES, type DanmakuPreferences } from './danmaku-preferences'
import { DanmakuScheduler, nextClockHour, type DanmakuContext } from './danmaku-scheduler'

const ACTIVITY: DanmakuActivity = {
  key: 'task:bg-1',
  mode: 'task',
  title: '登录重构',
  agent: 'claude',
  actor: 'Claude',
  action: '运行 vitest',
  state: 'running',
  elapsedSec: 120,
  target: { kind: 'task', id: 'bg-1' },
  isCurrent: false
}

function makeEvent(kind: DanmakuEvent['kind'], at: number, overrides: Partial<DanmakuEvent> = {}): DanmakuEvent {
  return {
    id: `ev-${kind}-${at}`,
    kind,
    activity: ACTIVITY,
    recentDone: ['修改 auth.ts'],
    fromBackground: true,
    at,
    ...overrides
  }
}

function ctx(overrides: Partial<DanmakuPreferences> = {}, reduced = false): DanmakuContext {
  return { prefs: { ...DEFAULT_DANMAKU_PREFERENCES, enabled: true, ...overrides }, locale: 'zh-CN', reduced }
}

const noDone = () => []
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('DanmakuScheduler', () => {
  it('never calls a model by default and pins a banner with a way there for background work', () => {
    const now = 10_000
    const requestAi = vi.fn()
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })

    scheduler.handleEvents([makeEvent('completed', now)], [], ctx())
    expect(requestAi).not.toHaveBeenCalled()

    const banner = scheduler.tick([], noDone, ctx(), 0)
    expect(banner?.variant).toBe('milestone')
    expect(banner?.pinned).toBe('top')
    expect(banner?.jumpTarget).toEqual({ kind: 'task', id: 'bg-1' })
    expect(banner?.sourceLabel).toBe('登录重构')
    expect(banner?.text).not.toMatch(/[{}]/)
  })

  it('turns what settles in the current view into a scrolling highlight with no jump', () => {
    let now = 10_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const current = { ...ACTIVITY, isCurrent: true }
    for (const kind of ['completed', 'awaiting', 'failed'] as const) {
      scheduler.handleEvents([makeEvent(kind, now, { activity: current, fromBackground: false })], [], ctx())
    }
    const shown = []
    for (let i = 0; i < 3; i++) {
      now += 5_000
      const item = scheduler.tick([], noDone, ctx(), 0)
      if (item) shown.push(item)
    }
    expect(shown).toHaveLength(3)
    for (const item of shown) {
      expect(item.variant).toBe('highlight')
      expect(item.pinned).toBeNull()
      expect(item.jumpTarget).toBeUndefined()
    }
  })

  it('nudges about work that is running, never about work waiting for the user', () => {
    let now = 10_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const waiting = { ...ACTIVITY, key: 'task:bg-2', state: 'awaiting' as const, action: '运行 rm -rf dist' }
    now += 20_000
    expect(scheduler.tick([waiting], noDone, ctx(), 0)).toBeNull()
    now += 20_000
    expect(scheduler.tick([waiting, ACTIVITY], noDone, ctx(), 0)?.text).not.toContain('rm -rf')
  })

  it('enforces maxVisible for scrolling lines while letting banners through', () => {
    let now = 20_000
    const scheduler = new DanmakuScheduler({ now: () => now })
    const c = ctx({ maxVisible: 3 })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    now += 5_000
    expect(scheduler.tick([ACTIVITY], noDone, c, 3)).toBeNull()
    expect(scheduler.tick([ACTIVITY], noDone, c, 2)).not.toBeNull()

    scheduler.handleEvents([makeEvent('awaiting', now)], [ACTIVITY], c)
    const alert = scheduler.tick([ACTIVITY], noDone, c, 3)
    expect(alert?.variant).toBe('alert')
    expect(alert?.pinned).toBe('bottom')
    expect(alert?.jumpTarget).toEqual({ kind: 'task', id: 'bg-1' })
  })

  it('sends the hourly limit, respects the cooldown and fills lines from the activity they were written for', async () => {
    let now = 100_000
    const other: DanmakuActivity = { ...ACTIVITY, key: 'task:bg-2', title: '支付页', target: { kind: 'task', id: 'bg-2' } }
    const requestAi = vi.fn().mockResolvedValue({
      lines: [{ text: '「{title}」还在「{step}」里打转', variant: 'progress', sourceIndex: 1 }],
      model: 'small',
      hourRequests: 1
    })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai', hourlyAiLimit: 30 })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY, other], c)
    expect(requestAi).toHaveBeenCalledTimes(1)
    expect(requestAi.mock.calls[0]?.[0]).toMatchObject({ hourlyLimit: 30, tone: 'roast' })
    await flush()

    // Shown later, over that activity as it is by then.
    const moved = { ...other, action: '改 checkout.ts' }
    const line = scheduler.tick([ACTIVITY, moved], noDone, c, 0)
    expect(line?.text).toBe('「支付页」还在「改 checkout.ts」里打转')

    now += 10_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    expect(requestAi).toHaveBeenCalledTimes(1)
  })

  it('stops asking until the next clock hour once core says the hour is spent', async () => {
    const start = new Date(2026, 11, 3, 10, 20).getTime()
    let now = start
    const requestAi = vi.fn().mockResolvedValue({ lines: [], model: null, skipped: 'limit', hourRequests: DEFAULT_DANMAKU_HOURLY_REQUESTS })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai' })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)

    // Past the cooldown but within the hour: lines still come, from the bank.
    now = new Date(2026, 11, 3, 10, 59, 59).getTime()
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)
    expect(scheduler.tick([ACTIVITY], noDone, c, 0)).not.toBeNull()

    now = nextClockHour(start)
    expect(now).toBe(new Date(2026, 11, 3, 11, 0).getTime())
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    expect(requestAi).toHaveBeenCalledTimes(2)
  })

  it('tries again after the cooldown when another request was still out', async () => {
    let now = 300_000
    const requestAi = vi.fn().mockResolvedValue({ lines: [], model: null, skipped: 'busy' })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai' })

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    now += 10_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    expect(requestAi).toHaveBeenCalledTimes(1)

    now += 40_000
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    expect(requestAi).toHaveBeenCalledTimes(2)
  })

  it('asks no model while reduced motion is on, and plays local lines instead', () => {
    const now = 400_000
    const requestAi = vi.fn()
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai' }, true)

    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    expect(scheduler.tick([ACTIVITY], noDone, c, 0)).not.toBeNull()
    for (let i = 0; i < 5; i++) scheduler.tick([ACTIVITY], noDone, c, 0)
    expect(requestAi).not.toHaveBeenCalled()
  })

  it('fills a custom line a model wrote from the activity it was written for', async () => {
    const now = 500_000
    const requestAi = vi.fn().mockResolvedValue({
      lines: [{ text: '{actor} 又把「{title}」盘活了', variant: 'chatter', sourceIndex: 0 }],
      model: 'small'
    })
    const scheduler = new DanmakuScheduler({ requestAi, aiSupported: () => true, now: () => now })
    const c = ctx({ source: 'ai', tone: 'custom', customPrompt: '武侠说书人' })
    scheduler.handleEvents([makeEvent('progress', now)], [ACTIVITY], c)
    await flush()
    expect(requestAi.mock.calls[0]?.[0]).toMatchObject({ tone: 'custom', customPrompt: '武侠说书人' })
    expect(scheduler.tick([ACTIVITY], noDone, c, 0)?.text).toBe('Claude 又把「登录重构」盘活了')
  })
})
