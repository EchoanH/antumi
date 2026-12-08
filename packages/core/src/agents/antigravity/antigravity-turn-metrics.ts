import { existsSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ChatModelRequest } from '@antumi/protocol'
import type { TurnRequestContext, TurnRequestResult } from '../agent-adapter'
import { transcriptTables } from '../../sqlite-transcripts'
import { protoFieldIter, type ProtoField } from '../../transcript-protobuf'
import { backendDataDir } from './antigravity-backend'
import { antigravityProviderHome } from './antigravity-provider'

// Covers timer granularity between prompt send and step creation without overlapping prior stages.
const START_TOLERANCE_MS = 50
const END_TOLERANCE_MS = 2000
// Covers small clock/pipe jitter when matching a wire text stream against a single DB step window.
const MATCH_START_TOLERANCE_MS = 200
const MATCH_END_TOLERANCE_MS = 2000
// Hard bounds so corrupt rows or huge databases can never stall core's event loop.
const MAX_ROWS_PER_PROBE = 256
const MAX_SKIPPED_SCAN = 64
const MAX_STEPS_PER_GENERATION = 64
const MAX_STEP_LOOKUPS_PER_PROBE = 512
const MAX_GEN_PROTO_FIELDS = 256
const MAX_CHAT_PROTO_FIELDS = 4096
const MAX_USAGE_PROTO_FIELDS = 64
const MAX_STEP_PROTO_FIELDS = 256
const MAX_TIMESTAMP_PROTO_FIELDS = 16
const MAX_PROTO_FIELDS_PER_PROBE = 65_536
const MAX_TIMESTAMP_SECONDS = 253_402_300_799
const MAX_TIMESTAMP_NANOS = 999_999_999
const MAX_STEP_INDEX = 0x7fff_ffff
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [0, 100, 300]

type ProtoBudget = {
  remaining: number
  parsed: number
}

type DecodedGeneration = {
  stepIndices: number[]
  responseTokens: number | null
}

type WindowGeneration = {
  idx: number
  createdMs: number
  finishedMs: number
  hasVisibleText: boolean
  isPureVisibleText: boolean
  responseTokens: number | null
}

export type TurnMetricsProbeStats = {
  rowsScanned: number
  rowsSkipped: number
  stepLookups: number
  protoFieldsParsed: number
}

export type TurnMetricsReadOptions = {
  retryDelaysMs?: readonly number[]
  onProbe?: (stats: TurnMetricsProbeStats) => void
}

function* boundedProtoFields(data: Uint8Array, maxFields: number, budget?: ProtoBudget): Generator<ProtoField> {
  const limit = budget ? Math.min(maxFields, budget.remaining) : maxFields
  for (const field of protoFieldIter(data, limit)) {
    if (budget) {
      budget.remaining--
      budget.parsed++
    }
    yield field
  }
}

function parseNonNegativeInt(entry: ProtoField, max = Number.MAX_SAFE_INTEGER): number | null {
  return entry.wire === 0 && typeof entry.value === 'number' && Number.isSafeInteger(entry.value) && entry.value >= 0 && entry.value <= max
    ? entry.value
    : null
}

function decodePackedStepIndices(bytes: Uint8Array, maxCount: number): number[] | null {
  const values: number[] = []
  let offset = 0
  while (offset < bytes.length) {
    if (values.length >= maxCount) return null
    let value = 0n
    let done = false
    for (let shift = 0n; shift < 70n && offset < bytes.length; shift += 7n) {
      const byte = bytes[offset++]!
      value |= BigInt(byte & 127) << shift
      if (!(byte & 128)) { done = true; break }
    }
    if (!done || value > BigInt(MAX_STEP_INDEX)) throw new Error('invalid packed step index')
    values.push(Number(value))
  }
  return values
}

// Strict google.protobuf.Timestamp decoder: distinguishes absent fields from negative/overflow
// varints or wrong wire types so malformed records are rejected rather than coerced to zero.
export function decodeProtoTimestampMs(bytes: Uint8Array | null, budget?: ProtoBudget): number | null {
  if (!bytes) return null
  let seconds: number | null = null
  let nanos: number | null = null
  try {
    for (const entry of boundedProtoFields(bytes, MAX_TIMESTAMP_PROTO_FIELDS, budget)) {
      if (entry.field === 1) {
        const value = parseNonNegativeInt(entry, MAX_TIMESTAMP_SECONDS)
        if (value === null) return null
        seconds = value
      } else if (entry.field === 2) {
        const value = parseNonNegativeInt(entry, MAX_TIMESTAMP_NANOS)
        if (value === null) return null
        nanos = value
      }
    }
  } catch {
    return null
  }
  if (seconds === null && nanos === null) return null
  const ms = (seconds ?? 0) * 1000 + (nanos ?? 0) / 1_000_000
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

// Antigravity gen_metadata protobuf fields: 1=chat_model (4=usage {3=output_tokens,
// 9=thinking_tokens, 10=response_tokens}), 2=step_indices (packed or unpacked int32).
function decodeGeneration(bytes: Uint8Array, budget: ProtoBudget): DecodedGeneration | null {
  let chatBytes: Uint8Array | null = null
  const stepIndices: number[] = []
  for (const each of boundedProtoFields(bytes, MAX_GEN_PROTO_FIELDS, budget)) {
    if (each.field === 1) {
      if (each.wire !== 2 || !(each.value instanceof Uint8Array)) return null
      chatBytes = each.value
    } else if (each.field === 2) {
      if (each.wire === 0 && typeof each.value === 'number') {
        if (stepIndices.length >= MAX_STEPS_PER_GENERATION) return null
        if (!Number.isSafeInteger(each.value) || each.value < 0 || each.value > MAX_STEP_INDEX) return null
        stepIndices.push(each.value)
      } else if (each.wire === 2 && each.value instanceof Uint8Array) {
        const packed = decodePackedStepIndices(each.value, MAX_STEPS_PER_GENERATION - stepIndices.length)
        if (!packed) return null
        stepIndices.push(...packed)
      } else {
        return null
      }
    }
  }
  if (!chatBytes || stepIndices.length === 0) return null

  let usageBytes: Uint8Array | null = null
  for (const each of boundedProtoFields(chatBytes, MAX_CHAT_PROTO_FIELDS, budget)) {
    if (each.field !== 4) continue
    if (each.wire !== 2 || !(each.value instanceof Uint8Array)) return { stepIndices, responseTokens: null }
    usageBytes = each.value
  }
  let responseTokens: number | null = null
  if (usageBytes) {
    let out: number | null = null
    let think: number | null = null
    let resp: number | null = null
    let usageInvalid = false
    for (const each of boundedProtoFields(usageBytes, MAX_USAGE_PROTO_FIELDS, budget)) {
      if (each.field === 3) {
        const value = parseNonNegativeInt(each)
        if (value === null) { usageInvalid = true; break }
        out = value
      } else if (each.field === 9) {
        const value = parseNonNegativeInt(each)
        if (value === null) { usageInvalid = true; break }
        think = value
      } else if (each.field === 10) {
        const value = parseNonNegativeInt(each)
        if (value === null) { usageInvalid = true; break }
        resp = value
      }
    }
    if (!usageInvalid) {
      if (resp !== null) {
        if (resp > 0 && (out === null || resp <= out)) responseTokens = resp
      } else if (out !== null && think !== null) {
        const visible = out - think
        if (visible > 0) responseTokens = visible
      }
    }
  }
  return { stepIndices, responseTokens }
}

function inspectSteps(
  stepStmt: ReturnType<DatabaseSync['prepare']>,
  stepIndices: readonly number[],
  stepBudget: { remaining: number },
  protoBudget: ProtoBudget
): { createdMs: number | null; finishedMs: number | null; hasVisibleText: boolean; isPureVisibleText: boolean; lookups: number; budgetExhausted: boolean } {
  const uniqueSteps = stepIndices.length === 1 ? stepIndices : [...new Set(stepIndices)]
  if (uniqueSteps.length > stepBudget.remaining || protoBudget.remaining <= 0) {
    return { createdMs: null, finishedMs: null, hasVisibleText: false, isPureVisibleText: false, lookups: 0, budgetExhausted: true }
  }
  let earliestCreated: number | null = null
  let latestFinished: number | null = null
  let hasVisibleText = false
  let hasToolCall = stepIndices.length > 1
  let lookups = 0
  for (const idx of uniqueSteps) {
    if (protoBudget.remaining <= 0) {
      return { createdMs: null, finishedMs: null, hasVisibleText: false, isPureVisibleText: false, lookups, budgetExhausted: true }
    }
    stepBudget.remaining--
    lookups++
    const row = stepStmt.get(idx)
    if (!row || typeof row !== 'object') continue
    const meta = 'metadata' in row && row.metadata instanceof Uint8Array ? row.metadata : null
    if (meta) {
      let createdBytes: Uint8Array | null = null
      let fin7Bytes: Uint8Array | null = null
      let fin8Bytes: Uint8Array | null = null
      let createdInvalid = false
      let fin7Invalid = false
      let fin8Invalid = false
      let metaOk = true
      try {
        for (const entry of boundedProtoFields(meta, MAX_STEP_PROTO_FIELDS, protoBudget)) {
          if (entry.field === 1) {
            if (entry.wire !== 2 || !(entry.value instanceof Uint8Array)) createdInvalid = true
            else createdBytes = entry.value
          } else if (entry.field === 7) {
            if (entry.wire !== 2 || !(entry.value instanceof Uint8Array)) fin7Invalid = true
            else fin7Bytes = entry.value
          } else if (entry.field === 8) {
            if (entry.wire !== 2 || !(entry.value instanceof Uint8Array)) fin8Invalid = true
            else fin8Bytes = entry.value
          }
        }
      } catch {
        metaOk = false
      }
      if (protoBudget.remaining <= 0) {
        return { createdMs: null, finishedMs: null, hasVisibleText: false, isPureVisibleText: false, lookups, budgetExhausted: true }
      }
      if (metaOk) {
        const created = createdInvalid ? null : decodeProtoTimestampMs(createdBytes, protoBudget)
        if (created !== null && (earliestCreated === null || created < earliestCreated)) earliestCreated = created
        const finished = (fin7Invalid ? null : decodeProtoTimestampMs(fin7Bytes, protoBudget))
          ?? (fin8Invalid ? null : decodeProtoTimestampMs(fin8Bytes, protoBudget))
          ?? created
        if (finished !== null && (latestFinished === null || finished > latestFinished)) latestFinished = finished
      }
    }
    const payload = 'step_payload' in row && row.step_payload instanceof Uint8Array ? row.step_payload : null
    if (!payload) continue
    try {
      let plannerBytes: Uint8Array | null = null
      let plannerInvalid = false
      for (const entry of boundedProtoFields(payload, MAX_STEP_PROTO_FIELDS, protoBudget)) {
        if (entry.field !== 20) continue
        if (entry.wire !== 2 || !(entry.value instanceof Uint8Array)) { plannerInvalid = true; break }
        plannerBytes = entry.value
      }
      if (!plannerInvalid && plannerBytes) {
        let responseBytes: Uint8Array | null = null
        let responseInvalid = false
        for (const entry of boundedProtoFields(plannerBytes, MAX_STEP_PROTO_FIELDS, protoBudget)) {
          if (entry.field === 7) hasToolCall = true
          else if (entry.field === 1) {
            if (entry.wire !== 2 || !(entry.value instanceof Uint8Array)) responseInvalid = true
            else responseBytes = entry.value
          }
        }
        if (!responseInvalid && responseBytes && Buffer.from(responseBytes).toString('utf8').trim().length > 0) {
          hasVisibleText = true
        }
      }
    } catch { /* Treat malformed payload as non-pure so tokens stay null. */ }
    if (protoBudget.remaining <= 0) {
      return { createdMs: null, finishedMs: null, hasVisibleText: false, isPureVisibleText: false, lookups, budgetExhausted: true }
    }
  }
  // Pure visible text requires a single planner response step with non-empty text and no tool calls.
  const isPureVisibleText = stepIndices.length === 1 && hasVisibleText && !hasToolCall
  return { createdMs: earliestCreated, finishedMs: latestFinished, hasVisibleText, isPureVisibleText, lookups, budgetExhausted: false }
}

function openMetricsDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    // Never sleep on SQLite locks on core's event loop; async retries handle transient contention.
    db.exec('PRAGMA busy_timeout=0; PRAGMA query_only=ON; BEGIN')
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

function isSqliteBusy(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if ('errcode' in error && (error.errcode === 5 || error.errcode === 6)) return true
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  return /database is (?:locked|busy)|SQLITE_(?:BUSY|LOCKED)/i.test(message)
}

function sleepUnref(ms: number): Promise<void> {
  if (ms <= 0) return new Promise((resolve) => setImmediate(resolve))
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref()
  })
}

export function antigravitySessionDbFile(context: Pick<TurnRequestContext, 'sessionsRoot' | 'conversationId' | 'backend' | 'accountHome' | 'route' | 'providerSessionId'>): string {
  const dataDir = context.route
    ? backendDataDir('agy-cli', antigravityProviderHome(context.sessionsRoot, context.conversationId, context.route))
    : backendDataDir(context.backend === 'agy-cli' ? 'agy-cli' : 'managed-acp', context.accountHome)
  return path.join(dataDir, 'conversations', `${context.providerSessionId}.db`)
}

type ProbeOutcome =
  | { status: 'retry'; partial: TurnRequestResult | null }
  | { status: 'done'; result: TurnRequestResult | null }

function probeOnce(
  dbFile: string,
  context: TurnRequestContext,
  eligibleIndices: readonly number[],
  onProbe?: (stats: TurnMetricsProbeStats) => void
): ProbeOutcome {
  if (!existsSync(dbFile)) return { status: 'retry', partial: null }
  const afterIdx = typeof context.cursor === 'number' && Number.isSafeInteger(context.cursor) ? context.cursor : -1
  const minStart = context.turnStartedAt! - START_TOLERANCE_MS
  const maxEnd = context.turnEndedAt + END_TOLERANCE_MS
  let db: DatabaseSync
  try {
    db = openMetricsDb(dbFile)
  } catch (error) {
    return isSqliteBusy(error) ? { status: 'retry', partial: null } : { status: 'done', result: null }
  }
  try {
    const tables = transcriptTables(db)
    if (!tables.has('gen_metadata') || !tables.has('steps')) return { status: 'done', result: null }
    const stepStmt = db.prepare('SELECT metadata, step_payload FROM steps WHERE idx = ?')
    const inWindow: WindowGeneration[] = []
    const stepBudget = { remaining: MAX_STEP_LOOKUPS_PER_PROBE }
    const protoBudget: ProtoBudget = { remaining: MAX_PROTO_FIELDS_PER_PROBE, parsed: 0 }
    let scanned = 0
    let skipped = 0
    let stepLookups = 0
    for (const row of db.prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx DESC LIMIT ?').iterate(afterIdx, MAX_ROWS_PER_PROBE)) {
      if (protoBudget.remaining <= 0) break
      scanned++
      const idx = typeof row.idx === 'number' && Number.isSafeInteger(row.idx) ? row.idx : null
      const data = row.data instanceof Uint8Array ? row.data : null
      if (idx === null || !data) {
        if (++skipped > MAX_SKIPPED_SCAN) break
        continue
      }
      let gen: DecodedGeneration | null = null
      try { gen = decodeGeneration(data, protoBudget) } catch { gen = null }
      if (protoBudget.remaining <= 0) break
      if (!gen || gen.stepIndices.length === 0) {
        if (++skipped > MAX_SKIPPED_SCAN) break
        continue
      }
      const step = inspectSteps(stepStmt, gen.stepIndices, stepBudget, protoBudget)
      stepLookups += step.lookups
      if (step.budgetExhausted) break
      if (step.createdMs === null) {
        if (++skipped > MAX_SKIPPED_SCAN) break
        continue
      }
      if (step.createdMs > maxEnd) continue
      if (step.createdMs < minStart) break
      inWindow.push({
        idx,
        createdMs: step.createdMs,
        finishedMs: step.finishedMs ?? step.createdMs,
        hasVisibleText: step.hasVisibleText,
        isPureVisibleText: step.isPureVisibleText,
        responseTokens: step.isPureVisibleText ? gen.responseTokens : null
      })
    }
    onProbe?.({ rowsScanned: scanned, rowsSkipped: skipped, stepLookups, protoFieldsParsed: protoBudget.parsed })
    if (inWindow.length === 0) return { status: 'retry', partial: null }
    inWindow.reverse()

    const textGens = inWindow.filter((g) => g.hasVisibleText)
    const merged = context.requests.map((req) => ({ ...req }))
    const claimed = new Set<number>()
    let improved = false
    let unresolved = 0

    for (const reqIndex of eligibleIndices) {
      const req = merged[reqIndex]!
      const firstTextAt = req.firstTextAt!
      const streamEndedAt = req.streamEndedAt!
      const containing: WindowGeneration[] = []
      let covered = false
      for (let i = 0; i < textGens.length; i++) {
        const g = textGens[i]!
        const next = textGens[i + 1]
        const winStart = g.createdMs - MATCH_START_TOLERANCE_MS
        const rawEnd = g.finishedMs + MATCH_END_TOLERANCE_MS
        const winEnd = next ? Math.min(rawEnd, next.createdMs) : rawEnd
        const coversRequest = !claimed.has(g.idx)
          && firstTextAt >= winStart
          && firstTextAt <= g.finishedMs + MATCH_START_TOLERANCE_MS
          && streamEndedAt <= rawEnd
        if (coversRequest) covered = true
        if (coversRequest && streamEndedAt <= winEnd) containing.push(g)
      }
      if (containing.length === 1) {
        const match = containing[0]!
        claimed.add(match.idx)
        if (match.isPureVisibleText) {
          if (match.responseTokens !== null) {
            merged[reqIndex] = { ...req, outputTokens: match.responseTokens }
            improved = true
          } else {
            // Pure visible-text generation exists, but its usage/tokens may still be flushing.
            unresolved++
          }
        }
      } else if (containing.length === 0 && !covered) {
        unresolved++
      }
    }

    const nextCursor = Math.max(afterIdx, inWindow.at(-1)!.idx)
    const result: TurnRequestResult = { requests: improved ? merged : [...context.requests], cursor: nextCursor }
    return unresolved > 0 ? { status: 'retry', partial: improved ? result : null } : { status: 'done', result }
  } catch (error) {
    return isSqliteBusy(error) ? { status: 'retry', partial: null } : { status: 'done', result: null }
  } finally {
    db.close()
  }
}

// Enriches Antigravity multi-request turns by filling missing visible-text outputTokens from the
// local SQLite gen_metadata table while preserving every driver-observed timestamp and token count.
export async function readAntigravityTurnRequests(
  context: TurnRequestContext,
  options: TurnMetricsReadOptions = {}
): Promise<TurnRequestResult | null> {
  if (context.turnStartedAt === null || !/^[\w-]+$/.test(context.providerSessionId)) return null
  const eligibleIndices: number[] = []
  for (let i = 0; i < context.requests.length; i++) {
    const req = context.requests[i]!
    if (req.outputTokens === null && req.firstTextAt !== null && req.streamEndedAt !== null && req.streamEndedAt > req.firstTextAt) {
      eligibleIndices.push(i)
    }
  }
  if (eligibleIndices.length === 0) return null
  const dbFile = antigravitySessionDbFile(context)
  const delays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  let lastPartial: TurnRequestResult | null = null
  for (const delay of delays) {
    await sleepUnref(delay)
    const outcome = probeOnce(dbFile, context, eligibleIndices, options.onProbe)
    if (outcome.status === 'done') return outcome.result
    if (outcome.partial) lastPartial = outcome.partial
  }
  return lastPartial
}
