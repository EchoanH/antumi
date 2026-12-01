import { z } from 'zod'
import { AGENT_CALL_TOOLS, AgentCallScope, AgentCallWorkspace, DirectAgentCall, MAX_MEMORY_CHARS, MEMORY_NOTE_TOOL, MemoryInput, MemoryScope, type ChatCatalog, type DelegationQuota, type DelegationTarget, type RpcConnection } from '@antumi/protocol'
import { memoryNoteText } from './mcp-memory-tools'

const dispatchArguments = z.object({ profileId: z.string().uuid().optional(), ...DirectAgentCall.partial().shape, instruction: z.string().trim().min(1).max(20000), ref: z.string().min(1).max(200) })
const argumentsFor = {
  list: z.object({}),
  dispatch: dispatchArguments,
  // On a core that lays members' worktrees out; an older one would drop the field and share the directories.
  dispatchInWorktree: dispatchArguments.extend({ workspace: AgentCallWorkspace.optional() }),
  // On a core that keeps members to the directories they are given; an older one would drop it.
  dispatchInScope: dispatchArguments.extend({ workspace: AgentCallWorkspace.optional(), scope: AgentCallScope.optional() }),
  status: z.object({}),
  cancel: z.object({ callId: z.string().uuid() }),
  resume: z.object({ callId: z.string().uuid() }),
  steer: z.object({ callId: z.string().uuid(), text: z.string().trim().min(1).max(4000) }),
  // On a core that takes a member up again in one step; an older one has no such step.
  steerOrInterrupt: z.object({ callId: z.string().uuid(), text: z.string().trim().min(1).max(4000), interrupt: z.boolean().optional() })
}
const rememberArguments = z.object({ profileId: z.string().uuid(), text: MemoryInput, scope: MemoryScope.optional() })
// The quota as an agent reads it: the window's name, how much is used, and a local clock for its reset.
function quotaSummary(quota: DelegationQuota) {
  const { window } = quota
  return { state: quota.state, ...window ? { window: window.kind, ...window.model ? { model: window.model } : {}, usedPercent: Math.round(window.usedPercent),
    ...window.resetsAt ? { resetsAt: new Date(window.resetsAt).toLocaleString('zh-CN', { hour12: false }) } : {} } : {}, ...quota.stale ? { stale: true } : {} }
}
// The models an agent called as it is takes, by id, with the efforts each takes: what dispatch's
// model and effort may be. null when the agent lists none.
const modelsOf = (catalog: ChatCatalog | null) => catalog?.models.length
  ? catalog.models.map((model) => ({ id: model.id, label: model.label, ...model.isDefault ? { default: true } : {}, ...model.efforts.length ? { efforts: model.efforts } : {} })) : null
const listed = (target: DelegationTarget, catalog: ChatCatalog | null) => target.profileId
  ? { id: target.profileId, name: target.name, description: target.description, agent: target.agent, capability: target.capability, quota: quotaSummary(target.quota) }
  : { name: target.name, agent: target.agent, readOnly: target.readOnly, quota: quotaSummary(target.quota), models: modelsOf(catalog) }
// Each direct agent's catalog, asked once per agent and provider.
async function catalogsFor(rpc: RpcConnection, targets: readonly DelegationTarget[]): Promise<Map<DelegationTarget, ChatCatalog | null>> {
  const found = new Map<string, Promise<ChatCatalog | null>>()
  const out = new Map<DelegationTarget, ChatCatalog | null>()
  for (const target of targets) {
    if (target.profileId) continue
    const key = `${target.agent}|${target.modelProvider ?? ''}`
    const asked = found.get(key) ?? rpc.call('conversations.chatCatalog', { agent: target.agent, ...(target.modelProvider ? { modelProvider: target.modelProvider } : {}) }).catch(() => null)
    found.set(key, asked)
    out.set(target, await asked)
  }
  return out
}
const descriptions = {
  list: '查找当前会话可以调用的智能体。带 id 的是用户配置的智能体，返回名称、擅长的工作、所用外部智能体和能力；不带 id 的是本机可直接调用的外部智能体，readOnly 表示能否只读工作，models 是它能用的模型（id、默认的标 default、各自接受的 effort），委派时的 model 和 effort 从这里选，不传就用默认。quota 是委派时会用到的额度：ok 充足，tight 紧张，exhausted 已用完（委派会被拒绝，resetsAt 后恢复），unknown 未知，provider 走模型服务、不计订阅额度。委派前先看额度，紧张时优先选额度充足的。',
  dispatch: '委派独立子任务，立即返回调用记录。用户配置的智能体传 profileId；外部智能体传 agent，可选 model 和 effort（取 antumi_agent_list 返回的 models 里的 id 和 efforts；简单的活用小模型或低 effort，难的活再用大的），capability 默认 readOnly，需要修改文件时传 develop。二者只传其一。额度已用完的会被拒绝。instruction 须包含目标、必要背景、文件范围和交付要求；子会话不继承聊天历史。ref 为本次工作自定的唯一引用，重试沿用。只读委派派出即开始，开发委派等你这一轮结束才开始；结果都在这一轮结束后送回并自动继续主会话，所以派完没有别的事就结束回合。',
  workspace: 'workspace 默认 shared：成员直接在主会话的目录里改，同目录的开发委派排队。worktree：成员在从当前提交拉出的独立 worktree 和分支上做，几个这样的委派可以并行，主会话也不用等；适合跨很多目录、彼此不重叠的机械性改动。要求主会话只有一个可写项目、是 Git 仓库、没有未提交的改动（未跟踪文件也算）。成员结束时把工作提交到自己的分支，结果里带分支名和提交数，由你合并并在合并后重新验证。每个 worktree 都要跑项目的 setup（可能装依赖），小改动不值得。',
  scope: 'shared 的开发委派可传 scope：成员能改的目录列表（相对主会话第一个项目，或绝对路径），要包括它运行的命令会写到的目录（构建输出、仿真目录、生成的文件）。scope 互不重叠的开发委派同时开始，重叠的排队；不传就占整个项目、与其他开发委派排队。能按目录拆开的活，一次派出几个带 scope 的委派再结束回合；先做完的结果会先送回，送回时会告诉你哪些成员还在改哪些目录，别动那些目录。只读委派和 worktree 委派不传 scope。',
  status: '查看当前会话的委派记录、状态和结果。不要反复轮询，结果会自动投递；在这里已看到的完成结果不会再投递。',
  cancel: '取消当前会话的一项委派，停止其 Agent 和归属命令，保留工作记录和文件。',
  resume: '让一项失败或被取消的委派在它原来的子会话里接着做，保留它之前的进度，结果像新委派一样自动送回，并标明是续跑。因中断、额度或报错失败的委派，优先续跑而不是重新委派；已完成、没启动成功或已续跑 3 次的不能续跑。不接受新的任务描述：任务有变化时重新委派。',
  steer: '把用户的一句纠偏或补充转达给正在工作的委派成员，比如用户说「让它别动某个目录」。这句话插进成员正在进行的这一轮，它在这一轮里接住，委派照常完成、结果照常送回。成员的 Agent 不支持插话、成员还没开始或这一轮已经结束时，不会发送，并返回原因。只转达纠偏和补充，不用它下达新任务：任务变了就取消后重新委派。',
  interrupt: '被拒绝后确实需要立刻纠正时，带 interrupt: true 重试：打断成员正在做的这一步，让它在原来的子会话里带着这句话接着做，已改的文件保留，委派不会被取消，结果仍自动送回。打断会丢掉成员这一步做到一半的工作，所以只在插不进去时用。'
}
const rememberDescription = '给一个你能调用的智能体留一条记忆。用户对它的工作提出今后也适用的要求或纠正时用（比如「以后让它审阅时先看测试」）：这样的话是在这条会话里说的，它自己听不到，记下后它下次开始工作时会在指令里看到。' +
  `profileId 取 ${AGENT_CALL_TOOLS.list} 里带 id 的智能体；直接调用的外部智能体没有记忆。text 一句话，写成陈述事实的句子，不写成指令，最多 ${MAX_MEMORY_CHARS} 字。` +
  'scope 可选：project 只在当前项目里适用，everywhere 在哪个项目都适用；不填时，这条会话只有一个项目就是 project，否则是 everywhere。' +
  '只记用户的长期要求：这次任务的内容、进度和结论写进委派的 instruction，不要记。'
// The error the project's untrusted setup gives, as an agent is told of it: the user allows it in settings.
const untrusted = (error: unknown) => error instanceof Error && 'reason' in error && error.reason === 'project-config-untrusted'
  ? `项目 ${error.message} 的 setup 命令还没确认，请用户到设置 → 项目确认后再派 worktree 委派` : null
const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error)
// features: what the core serves, read when the tools are made; a worktree member needs
// delegation-worktree, a member kept to some directories delegation-scope, a word passed on to a
// member managed-steer, interrupting it agent-call-redirect, and leaving it a note agent-memory.
export function agentToolsOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, id: string, features: readonly string[] = []) {
  const worktrees = features.includes('delegation-worktree')
  const scopes = worktrees && features.includes('delegation-scope')
  const steers = features.includes('managed-steer')
  const redirects = features.includes('agent-call-redirect')
  const describe = (kind: keyof typeof AGENT_CALL_TOOLS) => kind === 'dispatch' && worktrees ? `${descriptions.dispatch}${descriptions.workspace}${scopes ? descriptions.scope : ''}`
    : kind === 'steer' && redirects ? `${descriptions.steer}${descriptions.interrupt}` : descriptions[kind]
  const schema = (kind: keyof typeof AGENT_CALL_TOOLS) => kind === 'dispatch' && scopes ? argumentsFor.dispatchInScope
    : kind === 'dispatch' && worktrees ? argumentsFor.dispatchInWorktree
    : kind === 'steer' && redirects ? argumentsFor.steerOrInterrupt : argumentsFor[kind]
  // What the user says of a member's work is said to its caller; on a core that keeps agents'
  // memories the caller can leave it with the member.
  const remember = {
    spec: { name: MEMORY_NOTE_TOOL, description: rememberDescription, inputSchema: z.toJSONSchema(rememberArguments),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    run: async (raw: Record<string, unknown>) => {
      const args = rememberArguments.safeParse(raw)
      if (!args.success) return { content: [{ type: 'text' as const, text: `参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}` }], isError: true }
      try {
        const written = await withCore((rpc) => rpc.call('agentMemories.note', { conversationId: id, ...args.data }))
        return { content: [{ type: 'text' as const, text: memoryNoteText(written) }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: `没能记下：${reasonOf(error)}` }], isError: true }
      }
    }
  }
  const calls = ([...(['list', 'dispatch', 'status', 'cancel', 'resume'] as const), ...(steers ? ['steer' as const] : [])]).map((kind) => ({
    spec: { name: AGENT_CALL_TOOLS[kind], description: describe(kind),
      inputSchema: z.toJSONSchema(schema(kind)),
      // Passing a word on twice says it twice.
      annotations: { readOnlyHint: kind === 'list' || kind === 'status', destructiveHint: false, idempotentHint: kind !== 'steer', openWorldHint: false } },
    run: async (raw: Record<string, unknown>) => {
      try {
        let result: unknown
        if (kind === 'list') result = await withCore(async (rpc) => {
          if (!rpc.features.includes('direct-agent-calls')) return (await rpc.call('agentProfiles.available', { id })).map((profile) => ({ id: profile.id, name: profile.name, description: profile.description, agent: profile.agent, capability: profile.capability }))
          const targets = await rpc.call('agentCalls.targets', { id })
          const catalogs = await catalogsFor(rpc, targets)
          return targets.map((target) => listed(target, catalogs.get(target) ?? null))
        })
        else if (kind === 'dispatch') {
          const parsed = argumentsFor.dispatchInScope.parse(raw)
          if (parsed.workspace === 'worktree' && !worktrees) throw new Error('这个 core 不支持 worktree 委派，请不传 workspace')
          if (parsed.scope && !scopes) throw new Error('这个 core 不支持 scope，请不传 scope')
          result = await withCore((rpc) => rpc.call('agentCalls.dispatch', { id, ...(scopes ? parsed : worktrees ? argumentsFor.dispatchInWorktree.parse(raw) : argumentsFor.dispatch.parse(raw)) })).catch((error: unknown) => { throw new Error(untrusted(error) ?? (error instanceof Error ? error.message : String(error))) })
        }
        else if (kind === 'status') result = await withCore((rpc) => rpc.call('agentCalls.list', { id, read: true }))
        else if (kind === 'cancel') result = await withCore((rpc) => rpc.call('agentCalls.cancel', { id, ...argumentsFor.cancel.parse(raw) }))
        else if (kind === 'steer') {
          const { callId, text, interrupt } = argumentsFor.steerOrInterrupt.parse(raw)
          if (interrupt && !redirects) throw new Error('这个 core 不支持打断成员，请不传 interrupt')
          if (interrupt) result = await withCore((rpc) => rpc.call('agentCalls.redirect', { id, callId, note: text }))
          else {
            // Refused, the reason goes back as core gives it, with the one way left where there is one.
            await withCore((rpc) => rpc.call('agentCalls.steer', { id, callId, text })).catch((error: unknown) => {
              throw new Error(`${reasonOf(error)}${redirects ? '\n这句话没有送到成员。确实需要立刻纠正时，可以带 interrupt: true 重试，打断它正在做的这一步并带着这句话接着做。' : ''}`)
            })
            result = { ok: true, detail: '已送进成员正在进行的这一轮；委派照常完成，结果会自动送回' }
          }
        }
        else result = await withCore((rpc) => rpc.call('agentCalls.resume', { id, ...argumentsFor.resume.parse(raw) }))
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }
      }
    }
  }))
  return features.includes('agent-memory') ? [...calls, remember] : calls
}
