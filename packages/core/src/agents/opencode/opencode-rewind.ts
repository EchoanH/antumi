import path from 'node:path'
import { z } from 'zod'
import type { FileRewind } from '@antumi/protocol'
import { Rejection } from '../../rejection'
import type { AcpPlacement } from '../acp/acp-driver'
import type { RewindSession, SessionRewind } from '../agent-adapter'
import { opencodeApi } from './opencode-cli'

// Its ACP takes nothing back, but its own API does, on a session no process holds: staged (the files
// put back where asked), then committed, which drops the message and all after it. Its message ids
// grow with time, which is also how it tells what comes after.
const PAGE = 200
const Page = z.looseObject({ data: z.array(z.looseObject({ id: z.string(), text: z.string().catch('') })), cursor: z.looseObject({ next: z.string().nullish() }).optional() })
const FileDiffs = z.array(z.looseObject({ file: z.string(), additions: z.number().catch(0), deletions: z.number().catch(0) }))
const Diff = z.looseObject({ data: FileDiffs })
const Staged = z.looseObject({ data: z.looseObject({ files: FileDiffs.catch([]) }) })
const Placement = z.object({ text: z.string(), after: z.string().nullable(), reply: z.string().nullable() })

export type OpenCodeUserMessage = { id: string; text: string }

const UNPLACED = '没能在 OpenCode 的会话里对上这条消息'

const sessionPath = (at: RewindSession) => `/api/session/${encodeURIComponent(at.providerSessionId)}`

// Its user messages, oldest first: what the user said, not what it adds itself (synthetic, skill,
// compaction), which are messages of other types.
async function userMessages(at: RewindSession): Promise<OpenCodeUserMessage[]> {
  const found: OpenCodeUserMessage[] = []
  let query = new URLSearchParams({ type: 'user', order: 'asc', limit: String(PAGE) })
  while (true) {
    const page = Page.parse(await opencodeApi('GET', `${sessionPath(at)}/message?${query}`, at.cwd))
    found.push(...page.data)
    const next = page.cursor?.next
    if (!next || page.data.length < PAGE) return found
    query = new URLSearchParams({ type: 'user', cursor: next, limit: String(PAGE) })
  }
}

// Ahead of a process's first message goes Antumi's note, which the chat leaves out.
function said(kept: string, text: string): boolean {
  const message = text.trim()
  const held = kept.trim()
  return message !== '' && (held === message || held.endsWith(`\n\n${message}`))
}

// The user message of OpenCode's that one of Antumi's is, among those between the agent's messages
// around it: the first with its words, or for a command, which it keeps expanded, or a message of
// images alone, the only one there. Where none came before it in this stage, the whole session
// before is open, so its words must be unique.
export function placeMessage(users: readonly OpenCodeUserMessage[], placement: AcpPlacement): string | null {
  const { after, reply } = placement
  const between = users.filter((user) => (after === null || user.id > after) && (reply === null || user.id < reply))
  const matching = between.filter((user) => said(user.text, placement.text))
  const wordless = placement.text.trim() === '' || placement.text.trimStart().startsWith('/')
  const only = wordless && between.length === 1 ? between[0]?.id ?? null : null
  if (after !== null) return matching[0]?.id ?? only
  return matching.length === 1 ? matching[0]?.id ?? null : matching.length === 0 ? only : null
}

// What changes for the files. A diff runs forwards, from before the message to now: putting the
// files back runs it the other way.
function fileRewind(at: RewindSession, files: z.infer<typeof FileDiffs>, forwards: boolean): FileRewind {
  const added = files.reduce((sum, file) => sum + file.additions, 0)
  const deleted = files.reduce((sum, file) => sum + file.deletions, 0)
  return { canRewind: true, files: files.map((file) => path.resolve(at.cwd, file.file)), insertions: forwards ? deleted : added, deletions: forwards ? added : deleted, error: null }
}

export const opencodeRewind: SessionRewind = {
  async find(at, target) {
    const placement = Placement.safeParse(target).data
    if (!placement) throw new Rejection('rewind-unsupported', '这条消息发出时没有记下它在会话里的位置')
    const users = await userMessages(at).catch((error: unknown) => {
      throw new Rejection('rewind-unsupported', `没能读取 OpenCode 的会话：${error instanceof Error ? error.message : String(error)}`)
    })
    const id = placeMessage(users, placement)
    if (!id) throw new Rejection('rewind-unsupported', UNPLACED)
    return id
  },

  // Its diff of the turns from the message through the latest, which changes nothing.
  async preview(at, messageId) {
    const latest = (await userMessages(at)).at(-1)?.id
    const query = new URLSearchParams({ from: messageId, ...(latest && latest > messageId ? { to: latest } : {}) })
    return fileRewind(at, Diff.parse(await opencodeApi('GET', `${sessionPath(at)}/diff?${query}`, at.cwd)).data, true)
  },

  async rewind(at, messageId, files) {
    const staged = Staged.parse(await opencodeApi('POST', `${sessionPath(at)}/revert/stage`, at.cwd, { messageID: messageId, files }))
    try {
      await opencodeApi('POST', `${sessionPath(at)}/revert/commit`, at.cwd)
    } catch (error) {
      // Left staged, the session would read as cut while it is whole: put it, and the files, back.
      await opencodeApi('DELETE', `${sessionPath(at)}/revert`, at.cwd).catch(() => undefined)
      throw error
    }
    return fileRewind(at, files ? staged.data.files : [], false)
  }
}
