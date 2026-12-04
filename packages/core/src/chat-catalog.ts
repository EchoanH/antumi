import { refreshActiveAgentProxy, buildActiveAgentChildEnv } from './agent-proxy'
import type { AgentKind } from '@antumi/protocol'
import { spawn } from 'node:child_process'
import { z } from 'zod'
import type { ChatCatalog, ChatCommand, ChatItem } from '@antumi/protocol'
import { createLineDecoder, planLaunch, withoutEnv } from '@antumi/protocol/node'
import type { AgentCommand } from './agent-command'
import type { ChatDriver } from './chat-driver'

const PROBE_TIMEOUT_MS = 20_000
// Frames a probe has no use for: a thread, which Codex keeps in its history, and the skills a
// chat offers as commands.
const SKIPPED_METHODS: ReadonlySet<string> = new Set(['thread/start', 'thread/resume', 'skills/list'])

const Request = z.union([
  z.looseObject({ type: z.literal('control_request'), request_id: z.string() }).transform((frame) => frame.request_id),
  z.looseObject({ id: z.union([z.string(), z.number()]), method: z.string() }).transform((frame) => String(frame.id))
])
const Answer = z.union([
  z.looseObject({ type: z.literal('control_response'), response: z.looseObject({ request_id: z.string() }) }).transform((frame) => frame.response.request_id),
  // A Codex answer has no method; a request from it does.
  z.looseObject({ id: z.union([z.string(), z.number()]), method: z.undefined().optional() }).transform((frame) => String(frame.id))
])

export function catalogOf(items: readonly ChatItem[]): ChatCatalog | null {
  const state = items.findLast((item) => item.kind === 'state')
  const models = state?.kind === 'state' ? state.models.filter((model) => !model.unlisted) : []
  return models.length > 0 ? { models } : null
}

// Runs the agent's chat protocol only as far as it lists its models, then lets it go. A probe,
// not a session: nothing is sent to the model and nothing needs to outlive core, so it runs here
// rather than in the daemon, as `claude --version` does.
export async function probeChatCatalog(driver: ChatDriver, command: AgentCommand, cwd: string, timeoutMs = PROBE_TIMEOUT_MS, agent?: AgentKind): Promise<ChatCatalog | null> {
  return probeChat(driver, command, cwd, catalogOf, SKIPPED_METHODS, timeoutMs, agent)
}

// Commands belong to this folder and account, so they are never reused from another chat's catalog.
export async function probeChatCommands(driver: ChatDriver, command: AgentCommand, cwd: string, timeoutMs = PROBE_TIMEOUT_MS, agent?: AgentKind): Promise<ChatCommand[] | null> {
  return probeChat(driver, command, cwd, (items) => {
    const state = items.findLast((item) => item.kind === 'state')
    return state?.kind === 'state' ? state.commands : null
  }, new Set(['thread/start', 'thread/resume']), timeoutMs, agent, 150)
}

async function probeChat<T>(driver: ChatDriver, command: AgentCommand, cwd: string, read: (items: readonly ChatItem[]) => T | null, skipped: ReadonlySet<string>, timeoutMs: number, agent?: AgentKind, quietMs = 0): Promise<T | null> {
  if (agent) await refreshActiveAgentProxy()
  return new Promise((resolve) => {
    let launch
    try {
      launch = planLaunch(command.command, command.args, cwd, agent ? buildActiveAgentChildEnv(agent, command.env, command.unsetEnv) : { ...withoutEnv(process.env, command.unsetEnv), ...command.env })
    } catch {
      return resolve(null)
    }
    const child = spawn(launch.file, launch.args, { cwd, env: launch.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const waiting = new Set<string>()
    let settled = false
    let closed = false
    let quiet: ReturnType<typeof setTimeout> | undefined
    const finish = (catalog: T | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(quiet)
      if (closed || child.pid === undefined) { resolve(catalog); return }
      const kill = (hard: boolean) => {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
        } else child.kill(hard ? 'SIGKILL' : 'SIGTERM')
      }
      const force = setTimeout(() => { kill(true); resolve(catalog) }, 2000)
      force.unref()
      child.once('close', () => { clearTimeout(force); resolve(catalog) })
      child.stdin.end()
      kill(false)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    const write = () => {
      for (const frame of driver.due()) {
        const method = z.looseObject({ method: z.string() }).safeParse(frame)
        if (method.success && skipped.has(method.data.method)) continue
        driver.apply({ dir: 'out', at: Date.now(), frame })
        const id = Request.safeParse(frame)
        if (id.success) waiting.add(id.data)
        child.stdin.write(`${JSON.stringify(frame)}\n`)
      }
    }
    child.on('error', () => finish(null))
    child.on('close', () => { closed = true; finish(null) })
    child.stdin.on('error', () => finish(null))
    child.stdout.on('data', createLineDecoder((line) => {
      if (settled) return
      let frame: unknown
      try {
        frame = JSON.parse(line)
      } catch {
        return
      }
      clearTimeout(quiet)
      const answered = Answer.safeParse(frame)
      if (answered.success) waiting.delete(answered.data)
      driver.apply({ dir: 'in', at: Date.now(), frame })
      write()
      // Every question asked must have its answer, the default model and effort included.
      const catalog = read(driver.items.list())
      if (waiting.size === 0) {
        if (driver.failure() !== null) {
          finish(null)
        } else if (catalog !== null) {
          // ACP agents may announce commands just after acknowledging their session.
          if (quietMs) quiet = setTimeout(() => finish(read(driver.items.list())), quietMs)
          else finish(catalog)
        } else if (!quietMs && driver.catalogComplete?.()) {
          // A catalog-only driver that has finished its model read with an empty list has no further frames coming.
          finish(null)
        }
      }
    }))
    write()
  })
}
