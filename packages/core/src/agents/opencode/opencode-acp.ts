import { z } from 'zod'
import type { ChatRecord, ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { opencodeDialect } from './opencode-dialect'

export const OPENCODE_MODES = opencodeDialect.modes

export type OpenCodeGoalAction = 'start' | 'pause' | 'resume' | 'clear'
type GoalCommandSupport = 'unknown' | 'absent' | 'unconfirmed' | 'native'

const IncomingFrame = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional()
})
const ContentText = z.looseObject({ text: z.string().optional() })
const SessionUpdateParams = z.looseObject({
  sessionId: z.string(),
  update: z.looseObject({
    sessionUpdate: z.string(),
    toolCallId: z.string().optional(),
    content: z.unknown().optional(),
    availableCommands: z.array(z.looseObject({ name: z.string(), description: z.string(), kind: z.string().optional() })).optional()
  })
})
const PromptResult = z.looseObject({ stopReason: z.string().optional() })

const GOAL_QUOTES: Readonly<Record<string, string>> = { '"': '"', "'": "'", '“': '”', '‘': '’' }

function unquote(text: string): string {
  const quoted = /^(["'“‘])([\s\S]*)(["'”’])$/.exec(text)
  if (!quoted) return text
  return GOAL_QUOTES[quoted[1] ?? ''] === quoted[3] ? (quoted[2] ?? '').trim() : text
}

// Matches OpenCode's ACP slash parser (exact command name) and GoalPlugin's argument handling.
export function parseOpenCodeGoalCommand(text: string): OpenCodeGoalAction | null {
  const value = text.trim()
  if (!value.startsWith('/')) return null
  const [name, ...rest] = value.slice(1).split(/\s+/)
  if (name !== 'goal') return null
  const arg = unquote(rest.join(' ').trim())
  if (!arg) return null
  const control = arg.toLowerCase()
  if (control === 'pause' || control === 'resume' || control === 'clear') return control
  return 'start'
}

const NATIVE_GOAL_NOTICES: Readonly<Record<OpenCodeGoalAction, string>> = {
  start: '目标已在 OpenCode 后台运行，OpenCode 的 ACP 暂不推送实时进度；可用 /goal pause 暂停或 /goal clear 清除。',
  resume: '目标已在 OpenCode 后台恢复运行，OpenCode 的 ACP 暂不推送实时进度；可用 /goal pause 暂停或 /goal clear 清除。',
  pause: '已暂停 OpenCode 后台目标，OpenCode 的 ACP 暂不推送实时状态；可用 /goal resume 恢复或 /goal clear 清除。',
  clear: '已清除 OpenCode 后台目标，OpenCode 的 ACP 暂不推送实时状态。'
}

// OpenCode's ACP advertises commands and skills without a `kind` field; unless GoalPlugin's own
// command description was seen, avoid asserting that a background goal state changed.
const UNCONFIRMED_GOAL_NOTICE = '已提交 /goal 命令且回合已结束，未收到输出；若由 OpenCode 在后台继续执行，ACP 暂不推送实时状态或进度。'

function classifyGoalSupport(commands: ReadonlyArray<{ name: string; description: string; kind?: string }>): Exclude<GoalCommandSupport, 'unknown'> {
  const goal = commands.find((command) => command.name === 'goal' && command.kind !== 'skill')
  if (!goal) return 'absent'
  return /\bpause\s*\|\s*resume\s*\|\s*clear\b/i.test(goal.description) ? 'native' : 'unconfirmed'
}

type OutputProbe = { kind: 'text' } | { kind: 'item'; id: string }

function outputProbeOf(
  record: ChatRecord,
  frame: z.infer<typeof IncomingFrame> | undefined,
  activeTurn: string,
  session: string | null
): OutputProbe | null {
  if (record.dir === 'ask') return { kind: 'item', id: `a:${record.requestId}` }
  if (!frame) return null
  if (frame.method === 'session/request_permission' && frame.id !== undefined) {
    return { kind: 'item', id: `a:${typeof frame.id}:${frame.id}` }
  }
  if (frame.method !== 'session/update') return null
  const parsed = SessionUpdateParams.safeParse(frame.params).data
  if (!parsed || (session && parsed.sessionId !== session)) return null
  const { update } = parsed
  if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
    return (ContentText.safeParse(update.content).data?.text?.trim().length ?? 0) > 0 ? { kind: 'text' } : null
  }
  if ((update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') && update.toolCallId) {
    return { kind: 'item', id: `tool:${update.toolCallId}` }
  }
  if (update.sessionUpdate === 'plan') return { kind: 'item', id: `todos:${activeTurn}` }
  return null
}

export class OpenCodeAcp extends AcpDriver {
  private goalSupport: GoalCommandSupport = 'unknown'
  private activeGoal: { ref: string; action: OpenCodeGoalAction; hadOutput: boolean } | null = null

  constructor(stageId: string, options: ChatStageOptions) {
    super(opencodeDialect, stageId, options)
  }

  override apply(record: ChatRecord): void {
    const beforeTurn = this.activeTurnRef()
    const frame = record.dir === 'in' ? IncomingFrame.safeParse(record.frame).data : undefined
    this.observeCommands(frame)
    const probe = beforeTurn !== null && this.activeGoal?.ref === beforeTurn && !this.activeGoal.hadOutput
      ? outputProbeOf(record, frame, beforeTurn, this.providerSessionId())
      : null
    const beforeRevision = probe?.kind === 'item' ? this.items.get(probe.id)?.revision ?? 0 : 0

    super.apply(record)
    const afterTurn = this.activeTurnRef()

    if (beforeTurn === null && afterTurn !== null) {
      const user = this.items.get(`u:${afterTurn}`)
      const action = user?.kind === 'user' ? parseOpenCodeGoalCommand(user.text) : null
      this.activeGoal = action ? { ref: afterTurn, action, hadOutput: false } : null
      return
    }

    if (probe && afterTurn === beforeTurn && this.activeGoal) {
      if (probe.kind === 'text') {
        this.activeGoal.hadOutput = true
      } else {
        const after = this.items.get(probe.id)
        if (after && after.revision !== beforeRevision && (after.kind !== 'todos' || after.todos.length > 0)) {
          this.activeGoal.hadOutput = true
        }
      }
    }

    if (beforeTurn !== null && afterTurn === null) {
      const goal = this.activeGoal
      this.activeGoal = null
      if (!goal || goal.ref !== beforeTurn || goal.hadOutput || this.goalSupport === 'absent') return
      const turn = this.items.get(`turn:${goal.ref}`)
      if (turn?.kind !== 'turn' || turn.state !== 'completed') return
      const stopReason = frame && !frame.error ? PromptResult.safeParse(frame.result).data?.stopReason : undefined
      if (stopReason !== 'end_turn') return
      // OpenCode's ACP returns end_turn once GoalPlugin accepts `/goal`, leaving the loop in the background without streaming updates.
      const notice = this.goalSupport === 'native' ? NATIVE_GOAL_NOTICES[goal.action] : UNCONFIRMED_GOAL_NOTICE
      this.items.notice('info', notice, record.at, { id: `opencode-goal:${goal.ref}` })
    }
  }

  private observeCommands(frame: z.infer<typeof IncomingFrame> | undefined): void {
    if (frame?.method !== 'session/update') return
    const parsed = SessionUpdateParams.safeParse(frame.params).data
    if (!parsed || parsed.update.sessionUpdate !== 'available_commands_update') return
    const session = this.providerSessionId()
    if (session && parsed.sessionId !== session) return
    this.goalSupport = classifyGoalSupport(parsed.update.availableCommands ?? [])
  }
}
