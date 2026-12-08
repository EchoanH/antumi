import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { turnPerformance, type ChatItem, type ChatModelRequest } from '@antumi/protocol'
import { AttachmentStore } from '../../attachment-store'
import type { ChatRecord, ChatStageOptions } from '../../chat-driver'
import { ChatHost, type ChatStage } from '../../chat-host'
import { ChatLog } from '../../chat-log'
import { fakeChatDaemon } from '../../fake-chat-agent'
import { AcpDriver } from '../acp/acp-driver'
import { antigravityAgyCliDialect, antigravityDialect } from './antigravity-dialect'
import { antigravityProviderHome } from './antigravity-provider'
import { antigravitySessionDbFile, decodeProtoTimestampMs, readAntigravityTurnRequests, type TurnMetricsProbeStats } from './antigravity-turn-metrics'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function mkTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function encodeVarint(value: number | bigint): number[] {
  const out: number[] = []
  let remaining = typeof value === 'bigint' ? BigInt.asUintN(64, value) : BigInt.asUintN(64, BigInt(value))
  do {
    let byte = Number(remaining & 127n)
    remaining >>= 7n
    if (remaining > 0n) byte |= 128
    out.push(byte)
  } while (remaining > 0n)
  return out
}

function fieldVarint(field: number, value: number | bigint): Uint8Array {
  return Uint8Array.from([...encodeVarint(field * 8), ...encodeVarint(value)])
}

function fieldBytes(field: number, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([...encodeVarint(field * 8 + 2), ...encodeVarint(payload.length), ...payload])
}

function fieldText(field: number, text: string): Uint8Array {
  return fieldBytes(field, Buffer.from(text, 'utf8'))
}

function fieldFixed32(field: number, bytes: Uint8Array): Uint8Array {
  return Uint8Array.from([...encodeVarint(field * 8 + 5), ...bytes])
}

function fieldFixed64(field: number, bytes: Uint8Array): Uint8Array {
  return Uint8Array.from([...encodeVarint(field * 8 + 1), ...bytes])
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function encodeTimestampMs(ms: number): Uint8Array {
  const seconds = Math.floor(ms / 1000)
  const nanos = Math.round((ms - seconds * 1000) * 1_000_000)
  return concat(
    ...(seconds > 0 ? [fieldVarint(1, seconds)] : []),
    ...(nanos > 0 ? [fieldVarint(2, nanos)] : [])
  )
}

function encodeStepMeta(createdMs: number, finishedMs = createdMs): Uint8Array {
  return concat(fieldBytes(1, encodeTimestampMs(createdMs)), fieldBytes(7, encodeTimestampMs(finishedMs)))
}

function encodePlannerStepPayload(options: { response?: string; toolCall?: string }): Uint8Array {
  const pr = concat(
    ...(options.response !== undefined ? [fieldText(1, options.response)] : []),
    ...(options.toolCall !== undefined ? [fieldText(7, options.toolCall)] : [])
  )
  return fieldBytes(20, pr)
}

function encodeGeneration(options: {
  stepIndices: number[]
  packed?: boolean
  outputTokens?: number | bigint | null
  thinkingTokens?: number | bigint | null
  responseTokens?: number | bigint | null
}): Uint8Array {
  const usage = concat(
    ...(options.outputTokens != null ? [fieldVarint(3, options.outputTokens)] : []),
    ...(options.thinkingTokens != null ? [fieldVarint(9, options.thinkingTokens)] : []),
    ...(options.responseTokens != null ? [fieldVarint(10, options.responseTokens)] : [])
  )
  const chat = fieldBytes(1, usage.length ? fieldBytes(4, usage) : new Uint8Array())
  const steps = options.packed
    ? fieldBytes(2, Uint8Array.from(options.stepIndices.flatMap((idx) => encodeVarint(idx))))
    : concat(...options.stepIndices.map((idx) => fieldVarint(2, idx)))
  return concat(chat, steps)
}

function createSessionDb(dbFile: string): DatabaseSync {
  mkdirSync(path.dirname(dbFile), { recursive: true })
  const db = new DatabaseSync(dbFile)
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
  `)
  return db
}

describe('antigravity turn metrics and thought token accounting', () => {
  it('resolves session DB paths for agy-cli, managed-acp, managed account homes and third-party provider routes', () => {
    const base = { sessionsRoot: '/sessions', conversationId: 'conv-1', providerSessionId: 'ses-1' }
    expect(antigravitySessionDbFile({ ...base, backend: 'agy-cli', accountHome: '/acct' }))
      .toBe(path.join('/acct', 'antigravity-cli-acp', 'conversations', 'ses-1.db'))
    expect(antigravitySessionDbFile({ ...base, backend: 'managed-acp', accountHome: '/acct' }))
      .toBe(path.join('/acct', 'antigravity-acp', 'conversations', 'ses-1.db'))
    expect(antigravitySessionDbFile({ ...base, backend: null, accountHome: '/acct' }))
      .toBe(path.join('/acct', 'antigravity-acp', 'conversations', 'ses-1.db'))
    const route = { providerId: 'prov-1', baseUrl: 'https://gemini.example.test' }
    expect(antigravitySessionDbFile({ ...base, backend: 'agy-cli', route }))
      .toBe(path.join(antigravityProviderHome('/sessions', 'conv-1', route), 'antigravity-cli-acp', 'conversations', 'ses-1.db'))
  })

  it('rejects malformed protobuf timestamps including negative varints, out-of-range nanos, overflow, wrong wire types and truncation', () => {
    expect(decodeProtoTimestampMs(encodeTimestampMs(1_700_000_000_123))).toBeCloseTo(1_700_000_000_123, 2)
    // Negative seconds encoded as 10-byte two's-complement int64 varint must NOT coerce to 0.
    expect(decodeProtoTimestampMs(fieldVarint(1, -1n))).toBeNull()
    expect(decodeProtoTimestampMs(concat(fieldVarint(1, -1n), fieldVarint(2, 500_000_000)))).toBeNull()
    // Out-of-range nanos (>= 1e9) and negative nanos.
    expect(decodeProtoTimestampMs(concat(fieldVarint(1, 1000), fieldVarint(2, 1_500_000_000)))).toBeNull()
    expect(decodeProtoTimestampMs(concat(fieldVarint(1, 1000), fieldVarint(2, -1n)))).toBeNull()
    // Overflow seconds beyond RFC 3339 upper bound.
    expect(decodeProtoTimestampMs(fieldVarint(1, 999_999_999_999))).toBeNull()
    // Wrong wire type (length-delimited bytes or fixed64 for scalar/nested fields) and truncated varint.
    expect(decodeProtoTimestampMs(fieldText(1, 'bad'))).toBeNull()
    expect(decodeProtoTimestampMs(fieldFixed64(1, Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0])))).toBeNull()
    expect(decodeProtoTimestampMs(Uint8Array.from([0x08, 0x80]))).toBeNull()
    // Empty message carries neither seconds nor nanos.
    expect(decodeProtoTimestampMs(new Uint8Array())).toBeNull()
  })

  it('rejects fixed32/fixed64 wire types disguised as nested messages or packed step indices', async () => {
    const home = mkTempDir('antumi-agy-wire-')
    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-wire',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-wire'
    })
    const db = createSessionDb(dbFile)
    try {
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(10_200, 12_000), encodePlannerStepPayload({ response: 'Hello' }))
      // Step 2 uses a fixed64 wire type (1) for nested Timestamp field 1 instead of length-delimited (2).
      const fakeTsPayload = encodeTimestampMs(10_200)
      const fixed64Ts = new Uint8Array(8)
      fixed64Ts.set(fakeTsPayload.subarray(0, Math.min(8, fakeTsPayload.length)))
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(2, fieldFixed64(1, fixed64Ts), encodePlannerStepPayload({ response: 'Fake ts' }))

      // Row 0: fixed32 wire type (5) on field 2 (step_indices) disguised as packed [1].
      const validChat = fieldBytes(1, fieldBytes(4, concat(fieldVarint(3, 100), fieldVarint(10, 80))))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, concat(validChat, fieldFixed32(2, Uint8Array.from([1, 0, 0, 0]))))
      // Row 1: fixed64 wire type (1) on field 1 (chat_model) disguised as nested chat message.
      const tinyChat = fieldBytes(4, fieldVarint(10, 4))
      const fixed64Chat = new Uint8Array(8)
      fixed64Chat.set(tinyChat.subarray(0, Math.min(8, tinyChat.length)))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, concat(fieldFixed64(1, fixed64Chat), fieldVarint(2, 1)))
      // Row 2: points to step 2 whose Timestamp used fixed64 wire type.
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(2, encodeGeneration({ stepIndices: [2], packed: false, outputTokens: 100, responseTokens: 80 }))
    } finally {
      db.close()
    }

    const result = await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-wire',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-wire',
      turnStartedAt: 10_000,
      turnEndedAt: 12_500,
      turnState: 'completed',
      requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
      cursor: undefined
    }, { retryDelaysMs: [0] })
    expect(result).toBeNull()
  })

  it('enforces exact row, skip, per-generation step, and per-probe step lookup caps', async () => {
    const home = mkTempDir('antumi-agy-caps-')

    // 1. 1,000 corrupt rows stop at MAX_SKIPPED_SCAN (64 skipped -> break on 65th) with 0 step lookups.
    const corruptDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-corrupt',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-corrupt'
    })
    const corruptDb = createSessionDb(corruptDbFile)
    try {
      corruptDb.exec('BEGIN')
      const insertGen = corruptDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      for (let i = 0; i < 1000; i++) insertGen.run(i, Uint8Array.from([0x0a, 0xff]))
      corruptDb.exec('COMMIT')
    } finally {
      corruptDb.close()
    }
    const corruptProbes: TurnMetricsProbeStats[] = []
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-corrupt',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-corrupt',
      turnStartedAt: 10_000,
      turnEndedAt: 12_000,
      turnState: 'completed',
      requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
      cursor: undefined
    }, { retryDelaysMs: [0], onProbe: (stats) => corruptProbes.push(stats) })).toBeNull()
    expect(corruptProbes).toEqual([{ rowsScanned: 65, rowsSkipped: 65, stepLookups: 0, protoFieldsParsed: 0 }])

    // 2. Skip-cap boundary: 64 corrupt rows ahead of target still reach idx 0; 65 corrupt rows stop before it.
    const skipBoundaryDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-skip-cap',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-skip-cap'
    })
    const skipDb = createSessionDb(skipBoundaryDbFile)
    try {
      skipDb.exec('BEGIN')
      skipDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(0, encodeStepMeta(10_200, 11_800), encodePlannerStepPayload({ response: 'Found' }))
      skipDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [0], packed: true, outputTokens: 400, thinkingTokens: 79, responseTokens: 321 }))
      const insertGen = skipDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      for (let i = 1; i <= 64; i++) insertGen.run(i, Uint8Array.from([0x0a, 0xff]))
      skipDb.exec('COMMIT')

      const probes64: TurnMetricsProbeStats[] = []
      const found64 = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-skip-cap',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-skip-cap',
        turnStartedAt: 10_000,
        turnEndedAt: 12_000,
        turnState: 'completed',
        requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0], onProbe: (stats) => probes64.push(stats) })
      expect(found64?.requests[0]?.outputTokens).toBe(321)
      expect(probes64).toEqual([expect.objectContaining({ rowsScanned: 65, rowsSkipped: 64, stepLookups: 1 })])

      skipDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(65, Uint8Array.from([0x0a, 0xff]))
      const probes65: TurnMetricsProbeStats[] = []
      const stopped65 = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-skip-cap',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-skip-cap',
        turnStartedAt: 10_000,
        turnEndedAt: 12_000,
        turnState: 'completed',
        requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0], onProbe: (stats) => probes65.push(stats) })
      expect(stopped65).toBeNull()
      expect(probes65).toEqual([{ rowsScanned: 65, rowsSkipped: 65, stepLookups: 0, protoFieldsParsed: 0 }])
    } finally {
      skipDb.close()
    }

    // 3. Total-row cap (MAX_ROWS_PER_PROBE = 256): 255 future single-step rows reach idx 0; 256 stop before it.
    const rowCapDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-row-cap',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-row-cap'
    })
    const rowCapDb = createSessionDb(rowCapDbFile)
    try {
      rowCapDb.exec('BEGIN')
      const insertStep = rowCapDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)')
      const insertGen = rowCapDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      insertStep.run(0, encodeStepMeta(10_200, 11_800), encodePlannerStepPayload({ response: 'Row cap target' }))
      insertGen.run(0, encodeGeneration({ stepIndices: [0], packed: true, outputTokens: 500, thinkingTokens: 56, responseTokens: 444 }))
      for (let i = 1; i <= 255; i++) {
        insertStep.run(i, encodeStepMeta(50_000 + i * 10, 50_005 + i * 10), encodePlannerStepPayload({ response: 'Future' }))
        insertGen.run(i, encodeGeneration({ stepIndices: [i], packed: true, outputTokens: 50, responseTokens: 40 }))
      }
      rowCapDb.exec('COMMIT')

      const probes255: TurnMetricsProbeStats[] = []
      const found255 = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-row-cap',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-row-cap',
        turnStartedAt: 10_000,
        turnEndedAt: 12_000,
        turnState: 'completed',
        requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0], onProbe: (stats) => probes255.push(stats) })
      expect(found255?.requests[0]?.outputTokens).toBe(444)
      expect(probes255).toEqual([expect.objectContaining({ rowsScanned: 256, rowsSkipped: 0, stepLookups: 256 })])

      insertStep.run(256, encodeStepMeta(90_000, 90_100), encodePlannerStepPayload({ response: 'Future 256' }))
      insertGen.run(256, encodeGeneration({ stepIndices: [256], packed: true, outputTokens: 50, responseTokens: 40 }))
      const probes256: TurnMetricsProbeStats[] = []
      const stopped256 = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-row-cap',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-row-cap',
        turnStartedAt: 10_000,
        turnEndedAt: 12_000,
        turnState: 'completed',
        requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0], onProbe: (stats) => probes256.push(stats) })
      expect(stopped256).toBeNull()
      expect(probes256).toEqual([expect.objectContaining({ rowsScanned: 256, rowsSkipped: 0, stepLookups: 256 })])
    } finally {
      rowCapDb.close()
    }

    // 4. Abnormal generations with 50,000 packed OR 500,000 unpacked repeated step indices abort mid-stream
    //    at the 65th step index without pre-allocating all fields or running any step lookups.
    const hugeStepsDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-huge-steps',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-huge-steps'
    })
    const hugeStepsDb = createSessionDb(hugeStepsDbFile)
    try {
      hugeStepsDb.exec('BEGIN')
      hugeStepsDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(0, encodeStepMeta(10_200, 11_800), encodePlannerStepPayload({ response: 'Valid target' }))
      hugeStepsDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [0], packed: true, outputTokens: 600, thinkingTokens: 45, responseTokens: 555 }))
      const hugePacked = encodeGeneration({ stepIndices: Array.from({ length: 50_000 }, () => 0), packed: true, outputTokens: 100, responseTokens: 80 })
      const insertGen = hugeStepsDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      for (let i = 1; i <= 10; i++) insertGen.run(i, hugePacked)
      hugeStepsDb.exec('COMMIT')
    } finally {
      hugeStepsDb.close()
    }
    const hugeStepProbes: TurnMetricsProbeStats[] = []
    const hugeStepResult = await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-huge-steps',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-huge-steps',
      turnStartedAt: 10_000,
      turnEndedAt: 12_000,
      turnState: 'completed',
      requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
      cursor: undefined
    }, { retryDelaysMs: [0], onProbe: (stats) => hugeStepProbes.push(stats) })
    expect(hugeStepResult?.requests[0]?.outputTokens).toBe(555)
    expect(hugeStepProbes).toEqual([expect.objectContaining({ rowsScanned: 11, rowsSkipped: 10, stepLookups: 1 })])

    // 4b. Unpacked 500,000 repeated field-2 entries across 65 rows must stop streaming on the 65th step index per row.
    const unpackedDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-huge-unpacked',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-huge-unpacked'
    })
    const unpackedDb = createSessionDb(unpackedDbFile)
    try {
      const chatHeader = fieldBytes(1, fieldBytes(4, concat(fieldVarint(3, 100), fieldVarint(10, 80))))
      const unpackedHalfMillion = new Uint8Array(chatHeader.length + 500_000 * 2)
      unpackedHalfMillion.set(chatHeader, 0)
      for (let off = chatHeader.length; off < unpackedHalfMillion.length; off += 2) {
        unpackedHalfMillion[off] = 0x10 // field 2, wire 0
        unpackedHalfMillion[off + 1] = 0x00 // value 0
      }
      unpackedDb.exec('BEGIN')
      const insertGen = unpackedDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      for (let i = 0; i < 65; i++) insertGen.run(i, unpackedHalfMillion)
      unpackedDb.exec('COMMIT')
    } finally {
      unpackedDb.close()
    }
    const unpackedProbes: TurnMetricsProbeStats[] = []
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-huge-unpacked',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-huge-unpacked',
      turnStartedAt: 10_000,
      turnEndedAt: 12_000,
      turnState: 'completed',
      requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
      cursor: undefined
    }, { retryDelaysMs: [0], onProbe: (stats) => unpackedProbes.push(stats) })).toBeNull()
    // 1 chat_model field + 65 field-2 step entries (breaks on 65th) per row across 65 rows = 4,290 fields (vs 32.5M).
    expect(unpackedProbes).toEqual([{ rowsScanned: 65, rowsSkipped: 65, stepLookups: 0, protoFieldsParsed: 65 * 66 }])

    // 4c. Hostile inner chat_model messages with 5,000 unknown fields each are capped by per-message & per-probe proto budgets.
    const protoBudgetDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-proto-budget',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-proto-budget'
    })
    const protoBudgetDb = createSessionDb(protoBudgetDbFile)
    try {
      const noisyChat = new Uint8Array(5000 * 2)
      for (let off = 0; off < noisyChat.length; off += 2) {
        noisyChat[off] = 0x48 // field 9, wire 0
        noisyChat[off + 1] = 0x01
      }
      const noisyGen = concat(fieldBytes(1, noisyChat), fieldVarint(2, 0))
      protoBudgetDb.exec('BEGIN')
      const insertGen = protoBudgetDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      for (let i = 0; i < 20; i++) insertGen.run(i, noisyGen)
      protoBudgetDb.exec('COMMIT')
    } finally {
      protoBudgetDb.close()
    }
    const protoBudgetProbes: TurnMetricsProbeStats[] = []
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-proto-budget',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-proto-budget',
      turnStartedAt: 10_000,
      turnEndedAt: 12_000,
      turnState: 'completed',
      requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
      cursor: undefined
    }, { retryDelaysMs: [0], onProbe: (stats) => protoBudgetProbes.push(stats) })).toBeNull()
    expect(protoBudgetProbes).toHaveLength(1)
    expect(protoBudgetProbes[0]!.protoFieldsParsed).toBe(65_536)
    expect(protoBudgetProbes[0]!.rowsScanned).toBeLessThan(20)
    expect(protoBudgetProbes[0]!.stepLookups).toBe(0)

    // 5. Per-probe step lookup budget (MAX_STEP_LOOKUPS_PER_PROBE = 512): 15x32 future steps reach idx 0; 16x32 exhaust budget.
    const stepBudgetDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-step-budget',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-step-budget'
    })
    const stepBudgetDb = createSessionDb(stepBudgetDbFile)
    try {
      stepBudgetDb.exec('BEGIN')
      const insertStep = stepBudgetDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)')
      const insertGen = stepBudgetDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      insertStep.run(0, encodeStepMeta(10_200, 11_800), encodePlannerStepPayload({ response: 'Budget target' }))
      insertGen.run(0, encodeGeneration({ stepIndices: [0], packed: true, outputTokens: 700, thinkingTokens: 34, responseTokens: 666 }))
      let nextStep = 1
      for (let g = 1; g <= 15; g++) {
        const indices: number[] = []
        for (let s = 0; s < 32; s++) {
          const stepIdx = nextStep++
          insertStep.run(stepIdx, encodeStepMeta(50_000 + g * 100, 50_050 + g * 100), fieldText(140, 'tool'))
          indices.push(stepIdx)
        }
        insertGen.run(g, encodeGeneration({ stepIndices: indices, packed: true, outputTokens: 100, responseTokens: 80 }))
      }
      stepBudgetDb.exec('COMMIT')

      const probes481: TurnMetricsProbeStats[] = []
      const found481 = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-step-budget',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-step-budget',
        turnStartedAt: 10_000,
        turnEndedAt: 12_000,
        turnState: 'completed',
        requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0], onProbe: (stats) => probes481.push(stats) })
      expect(found481?.requests[0]?.outputTokens).toBe(666)
      expect(probes481).toEqual([expect.objectContaining({ rowsScanned: 16, rowsSkipped: 0, stepLookups: 481 })])

      const extraIndices: number[] = []
      stepBudgetDb.exec('BEGIN')
      for (let s = 0; s < 32; s++) {
        const stepIdx = nextStep++
        insertStep.run(stepIdx, encodeStepMeta(60_000, 60_050), fieldText(140, 'tool'))
        extraIndices.push(stepIdx)
      }
      insertGen.run(16, encodeGeneration({ stepIndices: extraIndices, packed: true, outputTokens: 100, responseTokens: 80 }))
      stepBudgetDb.exec('COMMIT')

      const probes512: TurnMetricsProbeStats[] = []
      const stopped512 = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-step-budget',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-step-budget',
        turnStartedAt: 10_000,
        turnEndedAt: 12_000,
        turnState: 'completed',
        requests: [{ startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0], onProbe: (stats) => probes512.push(stats) })
      expect(stopped512).toBeNull()
      expect(probes512).toEqual([expect.objectContaining({ rowsScanned: 17, rowsSkipped: 0, stepLookups: 512 })])
    } finally {
      stepBudgetDb.close()
    }
  })

  it('retries when pure-text generation or usage commits late after a recent tool-only or mixed text+tool generation', async () => {
    const home = mkTempDir('antumi-agy-retry-cases-')

    // 1. Previous tool-only generation ends at 12,000ms (within 2s of text stream 13,000..13,500ms);
    //    must NOT stop early before the delayed pure-text generation commits.
    const delayedToolDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-tool-delay',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-tool-delay'
    })
    const toolDb = createSessionDb(delayedToolDbFile)
    try {
      toolDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(10_200, 12_000), encodePlannerStepPayload({ toolCall: 'read_file' }))
      toolDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(2, encodeStepMeta(11_800, 12_000), fieldText(140, 'ok'))
      toolDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1, 2], packed: true, outputTokens: 150, thinkingTokens: 50, responseTokens: 100 }))
      setTimeout(() => {
        toolDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(3, encodeStepMeta(12_200, 13_600), encodePlannerStepPayload({ response: 'Late reply' }))
        toolDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, encodeGeneration({ stepIndices: [3], packed: true, outputTokens: 300, thinkingTokens: 100, responseTokens: 200 }))
      }, 25)
      const toolResult = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-tool-delay',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-tool-delay',
        turnStartedAt: 10_000,
        turnEndedAt: 13_700,
        turnState: 'completed',
        requests: [
          { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null },
          { startedAt: null, firstTextAt: 13_000, streamEndedAt: 13_500, outputTokens: null }
        ],
        cursor: undefined
      }, { retryDelaysMs: [0, 40, 80] })
      expect(toolResult?.requests[1]?.outputTokens).toBe(200)
      expect(toolResult?.cursor).toBe(1)
    } finally {
      toolDb.close()
    }

    // 2. Previous MIXED text+tool generation ends at 12,000ms (within 2s of final text stream 13,000..13,500ms);
    //    must NOT treat 13,000..13,500ms as covered by the earlier mixed generation before the final generation commits.
    const delayedMixedDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-mixed-delay',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-mixed-delay'
    })
    const mixedDb = createSessionDb(delayedMixedDbFile)
    try {
      mixedDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(10_200, 11_800), encodePlannerStepPayload({ response: 'Checking file...', toolCall: 'read_file' }))
      mixedDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(2, encodeStepMeta(11_800, 12_000), fieldText(140, 'ok'))
      mixedDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1, 2], packed: true, outputTokens: 150, thinkingTokens: 50, responseTokens: 100 }))
      setTimeout(() => {
        mixedDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(3, encodeStepMeta(12_800, 13_600), encodePlannerStepPayload({ response: 'Final answer' }))
        mixedDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, encodeGeneration({ stepIndices: [3], packed: true, outputTokens: 300, thinkingTokens: 100, responseTokens: 200 }))
      }, 25)
      const mixedProbes: TurnMetricsProbeStats[] = []
      const mixedResult = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-mixed-delay',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-mixed-delay',
        turnStartedAt: 10_000,
        turnEndedAt: 13_700,
        turnState: 'completed',
        requests: [
          { startedAt: null, firstTextAt: 10_500, streamEndedAt: 11_500, outputTokens: null },
          { startedAt: null, firstTextAt: 13_000, streamEndedAt: 13_500, outputTokens: null }
        ],
        cursor: undefined
      }, { retryDelaysMs: [0, 40, 80], onProbe: (stats) => mixedProbes.push(stats) })
      expect(mixedProbes.length).toBeGreaterThanOrEqual(2)
      expect(mixedResult?.requests[0]?.outputTokens).toBeNull()
      expect(mixedResult?.requests[1]?.outputTokens).toBe(200)
      expect(mixedResult?.cursor).toBe(1)
    } finally {
      mixedDb.close()
    }

    // 3. Single delayed text request (13,000..13,500ms) right after an unclaimed mixed text+tool generation ending at 12,000ms.
    const delayedUnclaimedMixedDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-mixed-unclaimed',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-mixed-unclaimed'
    })
    const unclaimedDb = createSessionDb(delayedUnclaimedMixedDbFile)
    try {
      unclaimedDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(10_200, 12_000), encodePlannerStepPayload({ response: 'Working...', toolCall: 'read_file' }))
      unclaimedDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1], packed: true, outputTokens: 150, thinkingTokens: 50, responseTokens: 100 }))
      setTimeout(() => {
        unclaimedDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(2, encodeStepMeta(12_800, 13_600), encodePlannerStepPayload({ response: 'Done.' }))
        unclaimedDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, encodeGeneration({ stepIndices: [2], packed: true, outputTokens: 300, thinkingTokens: 100, responseTokens: 200 }))
      }, 25)
      const unclaimedProbes: TurnMetricsProbeStats[] = []
      const unclaimedResult = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-mixed-unclaimed',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-mixed-unclaimed',
        turnStartedAt: 10_000,
        turnEndedAt: 13_700,
        turnState: 'completed',
        requests: [{ startedAt: null, firstTextAt: 13_000, streamEndedAt: 13_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0, 40, 80], onProbe: (stats) => unclaimedProbes.push(stats) })
      expect(unclaimedProbes.length).toBeGreaterThanOrEqual(2)
      expect(unclaimedResult?.requests[0]?.outputTokens).toBe(200)
      expect(unclaimedResult?.cursor).toBe(1)
    } finally {
      unclaimedDb.close()
    }

    // 4. Matching pure-text generation exists initially without usage/tokens, then usage is updated.
    const delayedUsageDbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-usage-delay',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-usage-delay'
    })
    const usageDb = createSessionDb(delayedUsageDbFile)
    try {
      usageDb.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(20_200, 22_000), encodePlannerStepPayload({ response: 'Reply without usage yet' }))
      usageDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1], packed: true }))
      setTimeout(() => {
        usageDb.prepare('UPDATE gen_metadata SET data = ? WHERE idx = 0').run(encodeGeneration({ stepIndices: [1], packed: true, outputTokens: 500, thinkingTokens: 200, responseTokens: 300 }))
      }, 25)
      const usageResult = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-usage-delay',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-usage-delay',
        turnStartedAt: 20_000,
        turnEndedAt: 22_200,
        turnState: 'completed',
        requests: [{ startedAt: null, firstTextAt: 20_500, streamEndedAt: 21_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0, 40, 80] })
      expect(usageResult?.requests[0]?.outputTokens).toBe(300)
      expect(usageResult?.cursor).toBe(0)
    } finally {
      usageDb.close()
    }
  })

  it('fills only pure visible-text requests, keeps driver timings, rejects mixed text+tool calls, and never overwrites existing valid metrics', async () => {
    const home = mkTempDir('antumi-agy-metrics-')
    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-1'
    })
    const db = createSessionDb(dbFile)
    try {
      const insertStep = db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)')
      const insertGen = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      // Prior resumed turn (before turnStartedAt)
      insertStep.run(1, encodeStepMeta(10_000, 12_000), encodePlannerStepPayload({ response: 'old' }))
      insertGen.run(0, encodeGeneration({ stepIndices: [1], packed: true, outputTokens: 500, thinkingTokens: 100, responseTokens: 400 }))
      // Req 1: tool-only generation (must stay null)
      insertStep.run(5, encodeStepMeta(50_200, 56_000), encodePlannerStepPayload({ toolCall: 'run_command' }))
      insertStep.run(6, encodeStepMeta(55_000, 58_000), fieldText(140, 'tool-result'))
      insertGen.run(1, encodeGeneration({ stepIndices: [5, 6], packed: true, outputTokens: 1600, thinkingTokens: 400, responseTokens: 1200 }))
      // Req 2: mixed text + tool_call generation (must stay null, never contaminate visible-text TPS)
      insertStep.run(7, encodeStepMeta(60_000, 64_000), encodePlannerStepPayload({ response: 'Let me check.', toolCall: 'read_file' }))
      insertStep.run(8, encodeStepMeta(63_500, 65_000), fieldText(140, 'tool-result'))
      insertGen.run(2, encodeGeneration({ stepIndices: [7, 8], packed: true, outputTokens: 500, thinkingTokens: 200, responseTokens: 300 }))
      // Req 3: pure visible-text generation (unpacked stepIndices, responseTokens derived from output - thinking)
      insertStep.run(9, encodeStepMeta(66_000, 82_000), encodePlannerStepPayload({ response: 'Final detailed answer.' }))
      insertGen.run(3, encodeGeneration({ stepIndices: [9], packed: false, outputTokens: 4800, thinkingTokens: 2200 }))
      // Empty cancelled row
      insertGen.run(4, encodeGeneration({ stepIndices: [], outputTokens: 0 }))
    } finally {
      db.close()
    }

    const driverRequests: ChatModelRequest[] = [
      { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null },
      { startedAt: null, firstTextAt: 61_000, streamEndedAt: 63_000, outputTokens: null },
      { startedAt: null, firstTextAt: 70_000, streamEndedAt: 80_000, outputTokens: null }
    ]
    const first = await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-1',
      turnStartedAt: 50_000,
      turnEndedAt: 82_500,
      turnState: 'completed',
      requests: driverRequests,
      cursor: undefined
    }, { retryDelaysMs: [0] })

    expect(first).not.toBeNull()
    expect(first?.cursor).toBe(3)
    expect(first?.requests).toEqual([
      { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null },
      { startedAt: null, firstTextAt: 61_000, streamEndedAt: 63_000, outputTokens: null },
      { startedAt: null, firstTextAt: 70_000, streamEndedAt: 80_000, outputTokens: 2600 }
    ])
    // Exact wire streaming window (10s) with pure visible tokens (2600) => 260 tok/s, TTFB remains null.
    expect(turnPerformance({ requests: first?.requests })).toEqual({
      ttfbMs: null,
      tps: 260,
      requests: [
        { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null },
        { index: 2, ttfbMs: null, streamMs: 2000, outputTokens: null, tps: null },
        { index: 3, ttfbMs: null, streamMs: 10_000, outputTokens: 2600, tps: 260 }
      ]
    })

    // Partial DB row missing output tokens must NOT overwrite an already-valid driver outputTokens value.
    const db2 = new DatabaseSync(dbFile)
    try {
      db2.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(10, encodeStepMeta(90_200, 93_000), encodePlannerStepPayload({ response: 'Quick answer.' }))
      db2.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(5, encodeGeneration({ stepIndices: [10], packed: true }))
    } finally {
      db2.close()
    }
    const alreadyValid: ChatModelRequest[] = [
      { startedAt: null, firstTextAt: 91_000, streamEndedAt: 92_000, outputTokens: 100 }
    ]
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-1',
      turnStartedAt: 90_000,
      turnEndedAt: 93_500,
      turnState: 'completed',
      requests: alreadyValid,
      cursor: first?.cursor
    }, { retryDelaysMs: [0] })).toBeNull()
  })

  it('stops iterating early on a large resumed DB without scanning historical rows, and handles mid-turn restart without cursor', async () => {
    const home = mkTempDir('antumi-agy-large-')
    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-large',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-large'
    })
    const db = createSessionDb(dbFile)
    try {
      db.exec('BEGIN')
      const insertStep = db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)')
      const insertGen = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)')
      // 2,000 old historical rows from prior stages before resume.
      for (let i = 0; i < 2000; i++) {
        const ts = 1_000_000 + i * 1000
        insertStep.run(i, encodeStepMeta(ts, ts + 500), encodePlannerStepPayload({ response: 'old' }))
        insertGen.run(i, encodeGeneration({ stepIndices: [i], packed: true, outputTokens: 50, thinkingTokens: 10, responseTokens: 40 }))
      }
      // 1 new generation for the active resumed turn (simulating core restart mid-turn with cursor=undefined).
      insertStep.run(2000, encodeStepMeta(5_000_200, 5_006_000), encodePlannerStepPayload({ response: 'Recovered reply.' }))
      insertGen.run(2000, encodeGeneration({ stepIndices: [2000], packed: true, outputTokens: 900, thinkingTokens: 300, responseTokens: 600 }))
      db.exec('COMMIT')
    } finally {
      db.close()
    }

    const largeProbes: TurnMetricsProbeStats[] = []
    const result = await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-large',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-large',
      turnStartedAt: 5_000_000,
      turnEndedAt: 5_006_500,
      turnState: 'completed',
      requests: [
        { startedAt: null, firstTextAt: null, streamEndedAt: null, outputTokens: null },
        { startedAt: null, firstTextAt: 5_002_000, streamEndedAt: 5_005_000, outputTokens: null }
      ],
      cursor: undefined
    }, { retryDelaysMs: [0], onProbe: (stats) => largeProbes.push(stats) })

    expect(largeProbes).toEqual([expect.objectContaining({ rowsScanned: 2, rowsSkipped: 0, stepLookups: 2 })])
    expect(result?.cursor).toBe(2000)
    expect(result?.requests[1]?.outputTokens).toBe(600)
    expect(turnPerformance({ requests: result?.requests }).tps).toBe(200)
  })

  it('retries asynchronously on SQLITE_BUSY lock contention and WAL flush delay, and handles cancelled turns with streamed text', async () => {
    const home = mkTempDir('antumi-agy-retry-')
    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-retry',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: 'ses-retry'
    })
    const writer = createSessionDb(dbFile)
    try {
      // Hold an EXCLUSIVE lock so the first read hits SQLITE_BUSY immediately (busy_timeout=0),
      // then commit the row after a short delay to verify non-blocking async retry picks it up.
      writer.exec('BEGIN EXCLUSIVE')
      writer.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(10_200, 14_000), encodePlannerStepPayload({ response: 'Partial reply' }))
      writer.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1], packed: true, outputTokens: 350, thinkingTokens: 150, responseTokens: 200 }))
      setTimeout(() => writer.exec('COMMIT'), 25)

      const result = await readAntigravityTurnRequests({
        sessionsRoot: home,
        conversationId: 'conv-retry',
        backend: 'agy-cli',
        accountHome: home,
        providerSessionId: 'ses-retry',
        turnStartedAt: 10_000,
        turnEndedAt: 14_200,
        turnState: 'interrupted',
        requests: [{ startedAt: null, firstTextAt: 11_500, streamEndedAt: 13_500, outputTokens: null }],
        cursor: undefined
      }, { retryDelaysMs: [0, 40, 80] })

      expect(result).toEqual({
        cursor: 0,
        requests: [{ startedAt: null, firstTextAt: 11_500, streamEndedAt: 13_500, outputTokens: 200 }]
      })
      expect(turnPerformance({ requests: result?.requests }).tps).toBe(100)
    } finally {
      writer.close()
    }
  })

  it('rejects invalid sessionId, corrupt protobuf rows, and negative token counts cleanly', async () => {
    const home = mkTempDir('antumi-agy-invalid-')
    expect(await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'agy-cli',
      accountHome: home,
      providerSessionId: '../escape',
      turnStartedAt: 1000,
      turnEndedAt: 2000,
      turnState: 'completed',
      requests: [{ startedAt: null, firstTextAt: 1200, streamEndedAt: 1800, outputTokens: null }],
      cursor: undefined
    }, { retryDelaysMs: [0] })).toBeNull()

    const dbFile = antigravitySessionDbFile({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'managed-acp',
      accountHome: home,
      providerSessionId: 'ses-bad'
    })
    const db = createSessionDb(dbFile)
    try {
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(1100, 1900), encodePlannerStepPayload({ response: 'Hello' }))
      // Negative responseTokens (-5n) and truncated row must both be ignored without throwing.
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1], packed: true, outputTokens: 100, responseTokens: -5n }))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, Uint8Array.from([0x0a, 0xff]))
    } finally {
      db.close()
    }
    const result = await readAntigravityTurnRequests({
      sessionsRoot: home,
      conversationId: 'conv-1',
      backend: 'managed-acp',
      accountHome: home,
      providerSessionId: 'ses-bad',
      turnStartedAt: 1000,
      turnEndedAt: 2000,
      turnState: 'completed',
      requests: [{ startedAt: null, firstTextAt: 1200, streamEndedAt: 1800, outputTokens: null }],
      cursor: undefined
    }, { retryDelaysMs: [0] })
    // Matching row exists in DB but its negative token count is rejected -> retries exhaust -> returns null (no overwrite).
    expect(result).toBeNull()
  })

  it('AcpDriver with Antigravity dialects does not double-count thoughtTokens and subtracts them on single-request fallback', () => {
    const options: ChatStageOptions = { cwd: '/repo', extraDirs: [], resume: null }
    for (const dialect of [antigravityAgyCliDialect, antigravityDialect]) {
      const driver = new AcpDriver(dialect, 'stage-1', options)
      const records: ChatRecord[] = [
        { dir: 'out', at: 1, frame: { jsonrpc: '2.0', id: 'antigravity-init', method: 'initialize', params: { protocolVersion: 1 } } },
        { dir: 'in', at: 2, frame: { jsonrpc: '2.0', id: 'antigravity-init', result: { protocolVersion: 1 } } },
        { dir: 'out', at: 3, frame: { jsonrpc: '2.0', id: 'antigravity-auth', method: 'authenticate', params: { methodId: 'oauth-personal' } } },
        { dir: 'in', at: 4, frame: { jsonrpc: '2.0', id: 'antigravity-auth', result: {} } },
        { dir: 'out', at: 5, frame: { jsonrpc: '2.0', id: 'antigravity-session', method: 'session/new', params: { cwd: '/repo', mcpServers: [] } } },
        { dir: 'in', at: 6, frame: { jsonrpc: '2.0', id: 'antigravity-session', result: { sessionId: 'ses-1' } } },
        { dir: 'out', at: 1000, ref: 'r1', frame: { jsonrpc: '2.0', id: 'antigravity-prompt-1', method: 'session/prompt', params: { sessionId: 'ses-1', prompt: [{ type: 'text', text: 'explain' }] } } },
        { dir: 'in', at: 2000, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } } } } },
        { dir: 'in', at: 3000, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 1 ' } } } } },
        { dir: 'in', at: 5000, frame: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Part 2' } } } } },
        { dir: 'in', at: 5010, frame: { jsonrpc: '2.0', id: 'antigravity-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 100, cachedReadTokens: 900, outputTokens: 320, thoughtTokens: 120, totalTokens: 1320 } } } }
      ]
      for (const record of records) driver.apply(record)
      const [turn] = driver.items.list().filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
      expect(turn?.usage).toEqual({ input: 1000, output: 320 })
      const taken = driver.takeTurnRequests()
      expect(taken).toHaveLength(1)
      // 320 total output - 120 thinking = 200 visible tokens over 2.0s => 100 tok/s
      expect(turnPerformance({ requests: taken[0]!.requests })).toEqual({
        ttfbMs: null,
        tps: 100,
        requests: [{ index: 1, ttfbMs: null, streamMs: 2000, outputTokens: 200, tps: 100 }]
      })
    }
  })

  it('ChatHost enriches Antigravity multi-request turns asynchronously (including delayed DB commit) and preserves them across log replay', async () => {
    const root = mkTempDir('antumi-agy-host-')
    const accountHome = mkTempDir('antumi-agy-acct-')
    mkdirSync(path.join(root, 'attachments'))
    const attachments = new AttachmentStore(path.join(root, 'attachments'))
    const daemon = fakeChatDaemon()
    let clock = 1000
    const providerSessionId = 'ses-host-1'
    const stage: ChatStage = {
      conversationId: 'conv-agy',
      stageId: 'stage-agy',
      agent: 'antigravity',
      accountHome,
      options: { backend: 'agy-cli', cwd: '/repo', extraDirs: [], resume: null }
    }

    const dbFile = antigravitySessionDbFile({
      sessionsRoot: root,
      conversationId: stage.conversationId,
      backend: 'agy-cli',
      accountHome,
      providerSessionId
    })
    const db = createSessionDb(dbFile)
    const emittedTurns: Array<Extract<ChatItem, { kind: 'turn' }>> = []

    const host = new ChatHost(
      daemon,
      root,
      attachments,
      {
        items: (_id, items) => {
          for (const item of items) if (item.kind === 'turn') emittedTurns.push(item)
        },
        delta: () => {},
        messages: () => {},
        provider: () => {},
        activity: () => {},
        offset: () => {},
        usage: () => {}
      },
      () => clock
    )
    daemon.deliver = (event) => {
      if (event.event === 'data') host.handleData(event.sessionId, event.offset, event.data)
      if (event.event === 'exit') host.handleExit(event.sessionId, event.exitCode)
    }

    try {
      const { sessionId } = await daemon.request('spawnPipe', { command: 'agy', args: [], cwd: '/repo', env: {} })
      await host.open(stage, sessionId, 0, false)
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-init', result: { protocolVersion: 1, agentInfo: { version: '1.5.22' } } })
      await new Promise<void>((resolve) => setImmediate(resolve))
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-session', result: { sessionId: providerSessionId } })
      await new Promise<void>((resolve) => setImmediate(resolve))

      clock = 10_000
      await host.send(stage.conversationId, 'check files and summarize')
      clock = 10_300
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', kind: 'read', status: 'in_progress', title: 'Read README' } } })
      clock = 12_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } } })
      clock = 14_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done ' } } } })
      clock = 16_000
      daemon.emit(sessionId, { jsonrpc: '2.0', method: 'session/update', params: { sessionId: providerSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'summarizing.' } } } })

      // Commit tool generation before session/prompt completes, but delay the pure-text final
      // generation slightly to exercise async WAL retry.
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(1, encodeStepMeta(10_200, 11_900), encodePlannerStepPayload({ toolCall: 'read_file' }))
      db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(2, encodeStepMeta(11_500, 12_000), fieldText(140, 'readme'))
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, encodeGeneration({ stepIndices: [1, 2], packed: true, outputTokens: 200, thinkingTokens: 50, responseTokens: 150 }))

      clock = 16_050
      daemon.emit(sessionId, { jsonrpc: '2.0', id: 'antigravity-prompt-1', result: { stopReason: 'end_turn', usage: { inputTokens: 1000, outputTokens: 800, thoughtTokens: 300, totalTokens: 1800 } } })

      // Synchronous completion writes the initial turn immediately without blocking on SQLite.
      expect(emittedTurns.at(-1)?.usage).toEqual({ input: 1000, output: 800 })
      expect(turnPerformance(emittedTurns.at(-1)!).tps).toBeNull()

      // Final pure-text generation flushes shortly after session/prompt response.
      setTimeout(() => {
        db.prepare('INSERT INTO steps (idx, metadata, step_payload) VALUES (?, ?, ?)').run(3, encodeStepMeta(12_200, 16_020), encodePlannerStepPayload({ response: 'Done summarizing.' }))
        db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, encodeGeneration({ stepIndices: [3], packed: true, outputTokens: 600, thinkingTokens: 200, responseTokens: 400 }))
      }, 30)

      await vi.waitFor(() => {
        expect(turnPerformance(emittedTurns.at(-1)!)).toEqual({
          ttfbMs: null,
          tps: 200,
          requests: [
            { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null },
            { index: 2, ttfbMs: null, streamMs: 2000, outputTokens: 400, tps: 200 }
          ]
        })
      }, { timeout: 2000 })
    } finally {
      db.close()
    }

    const logRecords = ChatLog.of(root, stage.conversationId, stage.stageId).read().records
    const requestRecords = logRecords.filter((r): r is Extract<ChatRecord, { dir: 'requests' }> => r.dir === 'requests')
    expect(requestRecords.length).toBeGreaterThanOrEqual(2)

    // Fresh ChatHost replaying ChatLog restores the exact enriched TPS (tool call excluded).
    const restarted = new ChatHost(
      daemon,
      root,
      attachments,
      { items: () => {}, delta: () => {}, messages: () => {}, provider: () => {}, activity: () => {}, offset: () => {}, usage: () => {} }
    )
    const turns = restarted.items({ ...stage, ended: true }).filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn')
    expect(turns).toHaveLength(1)
    expect(turns[0]?.usage).toEqual({ input: 1000, output: 800 })
    expect(turnPerformance(turns[0]!)).toEqual({
      ttfbMs: null,
      tps: 200,
      requests: [
        { index: 1, ttfbMs: null, streamMs: null, outputTokens: null, tps: null },
        { index: 2, ttfbMs: null, streamMs: 2000, outputTokens: 400, tps: 200 }
      ]
    })
  })
})
