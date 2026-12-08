import { describe, expect, it } from 'vitest'
import { agentDescriptor } from './agents'
import { ChatItem } from './chat'
import { evaluateModelRequest, formatTps, formatTtfb, shouldShowTurnPerformance, turnPerformance, turnPerformanceVisibility } from './turn-performance'

describe('turnPerformance', () => {
  it('computes TTFB and streaming TPS for a normal streamed request', () => {
    const perf = turnPerformance({
      requests: [{ startedAt: 1000, firstTextAt: 1650, streamEndedAt: 2650, outputTokens: 84 }]
    })
    expect(perf.ttfbMs).toBe(650)
    expect(perf.tps).toBeCloseTo(84, 5)
    expect(perf.requests).toEqual([
      { index: 1, ttfbMs: 650, streamMs: 1000, outputTokens: 84, tps: 84 }
    ])
  })

  it('evaluates multiple model requests independently without counting tool or inter-request gaps', () => {
    // Request 1: tool-only call (no visible text). Tool runs from 1500..6500 (5s).
    // Request 2: commentary text (6800..7000) + tool call (outputTokens null because mixed with tool JSON).
    // Request 3: final answer (9200..9700, 40 tokens in 500ms = 80 tokens/s).
    const perf = turnPerformance({
      requests: [
        { startedAt: 1000, firstTextAt: null, streamEndedAt: null, outputTokens: null },
        { startedAt: 6500, firstTextAt: 6800, streamEndedAt: 7000, outputTokens: null },
        { startedAt: 8800, firstTextAt: 9200, streamEndedAt: 9700, outputTokens: 40 }
      ]
    })
    expect(perf.ttfbMs).toBe(300)
    expect(perf.tps).toBeCloseTo(80, 5)
    expect(perf.tpsCoverage).toEqual({ measured: 1, total: 3 })
    expect(perf.requests).toEqual([
      { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null },
      { index: 2, ttfbMs: 300, streamMs: 200, outputTokens: null, tps: null },
      { index: 3, ttfbMs: 400, streamMs: 500, outputTokens: 40, tps: 80 }
    ])
  })

  it('aggregates weighted streaming TPS across multiple valid text-only requests in a steered turn', () => {
    const perf = turnPerformance({
      requests: [
        { startedAt: 100, firstTextAt: 300, streamEndedAt: 800, outputTokens: 30 },
        { startedAt: 2000, firstTextAt: 2250, streamEndedAt: 2750, outputTokens: 50 }
      ]
    })
    expect(perf.ttfbMs).toBe(200)
    expect(perf.tps).toBeCloseTo(80, 5)
    expect(perf.tpsCoverage).toBeUndefined()
    expect(perf.requests.map((r) => r.tps)).toEqual([60, 100])
  })

  it('returns null TPS when token usage is missing or zero, and null when streaming duration is zero', () => {
    expect(evaluateModelRequest({ startedAt: 100, firstTextAt: 400, streamEndedAt: 900, outputTokens: null })).toEqual({
      index: 1, ttfbMs: 300, streamMs: 500, outputTokens: null, tps: null
    })
    expect(evaluateModelRequest({ startedAt: 100, firstTextAt: 400, streamEndedAt: 900, outputTokens: 0 })).toEqual({
      index: 1, ttfbMs: 300, streamMs: 500, outputTokens: null, tps: null
    })
    expect(evaluateModelRequest({ startedAt: 100, firstTextAt: 400, streamEndedAt: 400, outputTokens: 25 })).toEqual({
      index: 1, ttfbMs: 300, streamMs: null, outputTokens: 25, tps: null
    })
  })

  it('returns null TTFB when request start or first visible text time is missing or out of order', () => {
    expect(evaluateModelRequest({ startedAt: null, firstTextAt: 400, streamEndedAt: 900, outputTokens: 25 }).ttfbMs).toBeNull()
    expect(evaluateModelRequest({ startedAt: 500, firstTextAt: 400, streamEndedAt: 900, outputTokens: 25 }).ttfbMs).toBeNull()
  })

  it('remains compatible with legacy turn items lacking requests', () => {
    const parsed = ChatItem.parse({
      id: 'turn:1',
      stageId: 'stage:1',
      revision: 1,
      at: 1000,
      kind: 'turn',
      state: 'completed',
      error: null,
      durationMs: 2500,
      usage: { input: 100, output: 50 }
    })
    if (parsed.kind !== 'turn') throw new Error('expected turn')
    expect(parsed.requests).toBeUndefined()
    expect(turnPerformance(parsed)).toEqual({ ttfbMs: null, tps: null, requests: [] })
  })

  it('formats TTFB and TPS consistently and shows fallback text instead of 0 when unavailable', () => {
    const empty = '暂无数据'
    const long = (ms: number) => `${Math.floor(ms / 60_000)} 分`
    const sec = (s: string) => `${s} 秒`
    expect(formatTtfb(null, long, sec, empty)).toBe('暂无数据')
    expect(formatTtfb(0, long, sec, empty)).toBe('0 ms')
    expect(formatTtfb(842.4, long, sec, empty)).toBe('842 ms')
    expect(formatTtfb(999.7, long, sec, empty)).toBe('1.0 秒')
    expect(formatTtfb(2350, long, sec, empty)).toBe('2.4 秒')
    expect(formatTtfb(59_990, long, sec, empty)).toBe('1 分')

    expect(formatTps(null, empty)).toBe('暂无数据')
    expect(formatTps(0, empty)).toBe('暂无数据')
    expect(formatTps(0.05, empty)).toBe('0.05 tokens/s')
    expect(formatTps(64.26, empty)).toBe('64.3 tokens/s')
  })

  it('hides the entire row when requests are absent or unsupported, and hides metrics an agent cannot report', () => {
    const claudeMetrics = agentDescriptor('claude').capabilities.turnMetrics
    const codexMetrics = agentDescriptor('codex').capabilities.turnMetrics
    const cursorMetrics = agentDescriptor('cursor').capabilities.turnMetrics
    const qoderMetrics = agentDescriptor('qoder').capabilities.turnMetrics

    expect(claudeMetrics).toEqual({ ttfb: true, tps: true })
    expect(codexMetrics).toEqual({ tps: true })
    expect(cursorMetrics).toBeUndefined()
    expect(qoderMetrics).toBeUndefined()

    // Historical or imported turn without requests -> hidden everywhere
    expect(turnPerformanceVisibility({ state: 'completed' }, claudeMetrics)).toEqual({
      visible: false,
      showTtfb: false,
      showTps: false
    })
    expect(shouldShowTurnPerformance({ state: 'completed', requests: [] }, claudeMetrics)).toBe(false)

    // Agents without turnMetrics capabilities (Cursor, Kimi, Qoder, etc.) -> strictly hidden even if non-null numbers appear
    const noMetricRequests = [{ startedAt: null, firstTextAt: 100, streamEndedAt: 600, outputTokens: null }]
    const unexpectedNumbers = [{ startedAt: 50, firstTextAt: 100, streamEndedAt: 600, outputTokens: 25 }]
    expect(turnPerformanceVisibility({ state: 'completed', requests: noMetricRequests }, cursorMetrics)).toEqual({
      visible: false,
      showTtfb: false,
      showTps: false
    })
    expect(turnPerformanceVisibility({ state: 'completed', requests: unexpectedNumbers }, qoderMetrics)).toEqual({
      visible: false,
      showTtfb: false,
      showTps: false
    })

    // TPS-only agent (Codex, Pi, ZCode, OpenCode, TRAE): never shows TTFB, shows TPS (or fallback when this turn lacked it)
    expect(turnPerformanceVisibility({ state: 'completed', requests: noMetricRequests }, codexMetrics)).toEqual({
      visible: true,
      showTtfb: false,
      showTps: true
    })

    // Claude Code: shows both TTFB and TPS when requests exist
    expect(turnPerformanceVisibility({ state: 'completed', requests: noMetricRequests }, claudeMetrics)).toEqual({
      visible: true,
      showTtfb: true,
      showTps: true
    })

    // A single unmeasured request can still explain why speed was unavailable.
    expect(turnPerformanceVisibility({ state: 'interrupted', requests: noMetricRequests }, claudeMetrics)).toEqual({
      visible: false,
      showTtfb: false,
      showTps: false
    })
    const requests = [{ ...noMetricRequests[0]!, tpsUnavailable: 'no-text-tokens' as const }]
    expect(shouldShowTurnPerformance({ state: 'interrupted', requests }, claudeMetrics)).toBe(true)
  })
})
