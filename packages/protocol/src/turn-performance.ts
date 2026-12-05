import type { ChatItem, ChatModelRequest } from './chat'

export type RequestPerformance = {
  index: number
  ttfbMs: number | null
  streamMs: number | null
  outputTokens: number | null
  tps: number | null
}

export type TurnPerformance = {
  ttfbMs: number | null
  tps: number | null
  requests: RequestPerformance[]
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
  return { index, ttfbMs, streamMs, outputTokens, tps }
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
  return { ttfbMs, tps, requests }
}

export function shouldShowTurnPerformance(
  turn: Pick<Extract<ChatItem, { kind: 'turn' }>, 'state' | 'requests'>,
  evaluated?: TurnPerformance
): boolean {
  if (turn.state === 'completed') return true
  const perf = evaluated ?? turnPerformance(turn)
  return perf.ttfbMs !== null || perf.tps !== null || perf.requests.length > 1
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
