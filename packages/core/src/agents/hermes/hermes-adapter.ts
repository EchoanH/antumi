import type { AgentAdapter } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { hermesDialect } from './hermes-dialect'
import { detectHermes, hermesCatalog, requireHermes } from './hermes-cli'

export const hermes: AgentAdapter = {
  kind: 'hermes',
  createDriver: (stageId, options) => new AcpDriver(hermesDialect, stageId, options),
  command: () => ({ command: 'hermes', args: ['acp'] }),
  permissionModes: Object.keys(hermesDialect.modes),
  fallbackMode: 'ask',
  // A session belongs to the folder it started in; its ACP fork takes a session whole (session/fork).
  session: { preassignedId: false, folderBound: true, nativeFork: 'latest' },
  // It loads its provider catalog and MCP tools before it answers the handshake.
  startTimeoutMs: 60_000,
  // Dangerous commands ask over ACP permission requests, which Antumi shows in the chat.
  mcpApproval: 'antumi',
  catalog: hermesCatalog,
  detect: detectHermes,
  launch: {
    mcp: (server) => server,
    prepare: async () => ({ command: await requireHermes() }),
    ready: async () => {}
  },
  turns: { serialized: true, stopAfterCancel: { cancelGraceMs: 3000, termGraceMs: 2000 }, retryByRestart: true, denialAsMessage: true },
  optionsFromState: true,
  discovery: { commands: ['hermes'], applications: {} }
}
