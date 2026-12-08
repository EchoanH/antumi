import type { ChatItem, ChatModelRequest } from './chat'

export type RequestPerformance = {
  index: number
  ttfbMs: number | null
  streamMs: number | null
  outputTokens: number | null
  tps: number | null
} & Pick<ChatModelRequest, 'reportedOutputTokens' | 'tpsUnavailable'>

export type TurnPerformance = {
  ttfbMs: number | null
  tps: number | null
  requests: RequestPerformance[]
  tpsCoverage?: { measured: number; total: number }
}

export function evaluateModelRequest(request: ChatModelRequest, index = 1): RequestPerformance {
  const ttfbMs = request.startedAt !== null
    && request.firstTextAt !== null
    && Number.isFinite(request.startedAt)
    && Number.isFinite(request.firstTextAt)
    && request.firstTextAt >= request.startedAt
    ? request.firstTextAt - request.startedAt
    : null
  const streamMs = request.firstTextAt !== null
    && request.streamEndedAt !== null
    && Number.isFinite(request.firstTextAt)
    && Number.isFinite(request.streamEndedAt)
    && request.streamEndedAt > request.firstTextAt
    ? request.streamEndedAt - request.firstTextAt
    : null
  const outputTokens = request.outputTokens !== null
    && Number.isFinite(request.outputTokens)
    && request.outputTokens > 0
    ? request.outputTokens
    : null
  const rawTps = outputTokens !== null && streamMs !== null && streamMs > 0
    ? outputTokens / (streamMs / 1000)
    : null
  const tps = rawTps !== null && Number.isFinite(rawTps) && rawTps > 0 ? rawTps : null
  const { reportedOutputTokens, tpsUnavailable } = request
  return {
    index, ttfbMs, streamMs, outputTokens, tps,
    ...(reportedOutputTokens !== undefined ? { reportedOutputTokens } : {}),
    ...(tps === null && tpsUnavailable ? { tpsUnavailable } : {})
  }
}

export function turnPerformance(turn: Pick<Extract<ChatItem, { kind: 'turn' }>, 'requests'>): TurnPerformance {
  const requests = (turn.requests ?? []).map((request, index) => evaluateModelRequest(request, index + 1))
  const ttfbMs = requests.find((request) => request.ttfbMs !== null)?.ttfbMs ?? null
  const valid = requests.filter((request): request is RequestPerformance & { outputTokens: number; streamMs: number; tps: number } =>
    request.tps !== null && request.outputTokens !== null && request.streamMs !== null
  )
  const totalTokens = valid.reduce((sum, request) => sum + request.outputTokens, 0)
  const totalStreamMs = valid.reduce((sum, request) => sum + request.streamMs, 0)
  const rawTps = valid.length > 0 && totalTokens > 0 && totalStreamMs > 0
    ? totalTokens / (totalStreamMs / 1000)
    : null
  const tps = rawTps !== null && Number.isFinite(rawTps) && rawTps > 0 ? rawTps : null
  return {
    ttfbMs, tps, requests,
    ...(requests.length > 1 && valid.length < requests.length ? { tpsCoverage: { measured: valid.length, total: requests.length } } : {})
  }
}

export type TurnMetricsCapability = {
  ttfb?: boolean
  tps?: boolean
}

export type TurnPerformanceVisibility = {
  visible: boolean
  showTtfb: boolean
  showTps: boolean
}

export function hasRequestPerformanceDetails(requests: readonly RequestPerformance[], showTps: boolean): boolean {
  return requests.length > 1 || requests.some((request) =>
    request.reportedOutputTokens !== undefined || (showTps && request.tpsUnavailable !== undefined))
}

export function turnPerformanceVisibility(
  turn: Pick<Extract<ChatItem, { kind: 'turn' }>, 'state' | 'requests'>,
  capability?: TurnMetricsCapability,
  evaluated?: TurnPerformance
): TurnPerformanceVisibility {
  if (!turn.requests || turn.requests.length === 0) {
    return { visible: false, showTtfb: false, showTps: false }
  }
  const showTtfb = Boolean(capability?.ttfb)
  const showTps = Boolean(capability?.tps)
  if (!showTtfb && !showTps) {
    return { visible: false, showTtfb: false, showTps: false }
  }
  const perf = evaluated ?? turnPerformance(turn)
  if (turn.state !== 'completed' && (!showTtfb || perf.ttfbMs === null)
    && (!showTps || perf.tps === null)
    && !hasRequestPerformanceDetails(perf.requests, showTps)) {
    return { visible: false, showTtfb: false, showTps: false }
  }
  return { visible: true, showTtfb, showTps }
}

export function shouldShowTurnPerformance(
  turn: Pick<Extract<ChatItem, { kind: 'turn' }>, 'state' | 'requests'>,
  capability?: TurnMetricsCapability,
  evaluated?: TurnPerformance
): boolean {
  return turnPerformanceVisibility(turn, capability, evaluated).visible
}

export function formatTpsValue(tps: number): string {
  return tps < 0.1 ? tps.toFixed(2) : tps.toFixed(1)
}

export function formatTps(tps: number | null, emptyText: string): string {
  if (tps === null || !Number.isFinite(tps) || tps <= 0) return emptyText
  return `${formatTpsValue(tps)} tokens/s`
}

export function formatTtfb(
  ttfbMs: number | null,
  formatLongDuration: (ms: number) => string,
  formatSeconds: (seconds: string) => string,
  emptyText: string
): string {
  if (ttfbMs === null || !Number.isFinite(ttfbMs) || ttfbMs < 0) return emptyText
  const ms = Math.round(ttfbMs)
  if (ms < 1000) return `${ms} ms`
  const tenths = Math.round(ttfbMs / 100)
  if (tenths < 600) return formatSeconds((tenths / 10).toFixed(1))
  return formatLongDuration(Math.max(60_000, ttfbMs))
}
