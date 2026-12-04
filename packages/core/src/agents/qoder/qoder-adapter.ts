import path from 'node:path'
import { RESERVED_MCP_SERVER_NAME } from '@antumi/protocol'
import type { AgentAdapter } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { createQoderAccounts } from './qoder-account'
import { detectQoderCli, qoderCatalog, qoderDefaultHome, qoderInstallation, qoderSignedIn, requireQoderCli } from './qoder-cli'
import { createQoderDialect } from './qoder-dialect'
import { QODER_VARIANTS, type QoderVariant } from './qoder-variant'

export function createQoderAdapter(variant: QoderVariant): AgentAdapter {
  const dialect = createQoderDialect(variant)
  const nativeRoot = `${variant.defaultHomeDirName}/bin/${variant.binaryName}`
  return {
    kind: variant.kind,
    globalSkillDirs: (env) => [path.join(qoderDefaultHome(variant, env), 'skills')],
    maintenance: {
      packageName: variant.packageName,
      native: {
        roots: { darwin: [nativeRoot], linux: [nativeRoot], win32: [nativeRoot] },
        args: ['update']
      }
    },
    createDriver: (stageId, options) => {
      const servers = [
        ...(options.mcp ? [RESERVED_MCP_SERVER_NAME] : []),
        ...(options.userMcp ?? []).map((server) => server.name)
      ]
      return new AcpDriver(servers.length ? createQoderDialect(variant, servers) : dialect, stageId, options)
    },
    // Extra projects go in session/new via additionalDirectories; skills use --plugin-dir.
    command: (launch) => ({
      command: variant.cli,
      args: ['--acp', ...(launch.skills ? ['--plugin-dir', launch.skills.dir] : [])],
      ...(launch.account ? { env: launch.account.env } : {})
    }),
    permissionModes: Object.keys(dialect.modes),
    fallbackMode: 'ask',
    // Native session/resume is verified; native fork keeps handoff isolation until MCP scope on fork is verified.
    session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
    startTimeoutMs: 60_000,
    // Auto and Bypass approve MCP calls themselves; Antumi keeps its terminal approval policy.
    mcpApproval: 'antumi',
    catalog: (cwd, account) => qoderCatalog(variant, cwd, account),
    detect: (pathEnv, platform) => detectQoderCli(variant, pathEnv, platform),
    signedIn: (home) => qoderSignedIn(variant, home),
    accounts: createQoderAccounts(variant),
    installation: (platform) => qoderInstallation(variant, platform),
    installWithoutApplication: true,
    launch: {
      mcp: (server) => server,
      prepare: async () => ({ command: await requireQoderCli(variant) }),
      ready: async () => {}
    },
    turns: { serialized: true, stopAfterCancel: { cancelGraceMs: 3000, termGraceMs: 2000 }, retryByRestart: true, denialAsMessage: true },
    optionsFromState: true,
    discovery: { commands: [variant.binaryName], applications: {} }
  }
}

export const qoder = createQoderAdapter(QODER_VARIANTS.qoder)
export const qodercn = createQoderAdapter(QODER_VARIANTS.qodercn)
