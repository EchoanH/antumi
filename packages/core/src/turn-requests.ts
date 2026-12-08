import type { ChatModelRequest } from '@antumi/protocol'

export type RequestDraft = {
  startedAt: number | null
  firstTextAt: number | null
  streamEndedAt: number | null
  hadThinking: boolean
  hadToolCall: boolean
  outputTokens: number | null
  reportedOutputTokens?: number
}

export function createRequestDraft(startedAt: number | null): RequestDraft {
  return {
    startedAt,
    firstTextAt: null,
    streamEndedAt: null,
    hadThinking: false,
    hadToolCall: false,
    outputTokens: null
  }
}

export function recordVisibleText(draft: RequestDraft, text: string, at: number): void {
  if (!text) return
  draft.firstTextAt ??= at
  draft.streamEndedAt = at
}

// Resolves visible-text output tokens when reported output tokens include thinking tokens
// (Claude, Codex, Pi, ZCode).
export function visibleOutputTokens(options: {
  totalOutput: number | null | undefined
  thinkingTokens?: number | null | undefined
  hadThinking: boolean
  hadToolCall: boolean
}): number | null {
  const { totalOutput, thinkingTokens, hadThinking, hadToolCall } = options
  if (hadToolCall || totalOutput == null || !Number.isFinite(totalOutput) || totalOutput <= 0) return null
  if (thinkingTokens != null && Number.isFinite(thinkingTokens) && thinkingTokens >= 0) {
    const visible = totalOutput - thinkingTokens
    return visible > 0 ? visible : null
  }
  if (hadThinking) return null
  return totalOutput
}

// Resolves visible-text output tokens when reply output tokens exclude thoughtTokens (ACP),
// rejecting cases where thinking streamed without a separate thoughtTokens count (e.g. OpenCode).
export function separateOutputTokens(options: {
  replyOutput: number | null | undefined
  thoughtTokens: number | null | undefined
  hadThinking: boolean
  hadToolCall: boolean
}): number | null {
  const { replyOutput, thoughtTokens, hadThinking, hadToolCall } = options
  if (hadToolCall || replyOutput == null || !Number.isFinite(replyOutput) || replyOutput <= 0) return null
  if (hadThinking && thoughtTokens == null) return null
  return replyOutput
}

export function finalizeRequestDraft(draft: RequestDraft): ChatModelRequest {
  const { firstTextAt, streamEndedAt, hadToolCall, reportedOutputTokens } = draft
  const outputTokens = hadToolCall ? null : draft.outputTokens
  let tpsUnavailable: ChatModelRequest['tpsUnavailable']
  if (firstTextAt === null) tpsUnavailable = hadToolCall ? 'tool-only' : 'no-text-stream'
  else if (hadToolCall) tpsUnavailable = 'mixed-with-tools'
  else if (streamEndedAt === null || streamEndedAt <= firstTextAt) tpsUnavailable = 'no-stream-duration'
  else if (outputTokens === null) tpsUnavailable = 'no-text-tokens'
  return {
    startedAt: draft.startedAt,
    firstTextAt,
    streamEndedAt,
    outputTokens,
    ...(reportedOutputTokens !== undefined && Number.isSafeInteger(reportedOutputTokens) && reportedOutputTokens >= 0 ? { reportedOutputTokens } : {}),
    ...(tpsUnavailable ? { tpsUnavailable } : {})
  }
}

// Whether a finished request has an observable visible-text stream window but lacks output tokens.
export function canEnrichRequestOutput(
  request: ChatModelRequest | undefined
): request is ChatModelRequest & { firstTextAt: number; streamEndedAt: number; outputTokens: null } {
  return request !== undefined
    && request.outputTokens === null
    && (request.tpsUnavailable === undefined || request.tpsUnavailable === 'no-text-tokens')
    && request.firstTextAt !== null
    && request.streamEndedAt !== null
    && request.streamEndedAt > request.firstTextAt
}
