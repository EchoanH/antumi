import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { AgentCliInstallation, ChatCatalog } from '@antumi/protocol'
import { launchFile } from '@antumi/protocol/node'
import { buildActiveAgentChildEnv, refreshActiveAgentProxy } from '../../agent-proxy'
import { probeChatCatalog } from '../../chat-catalog'
import { findOnPath, parseVersion } from '../../environment-check'
import { Rejection } from '../../rejection'
import type { AgentDetection } from '../agent-adapter'
import { ZCodeAppServer } from './zcode-app-server'
import { zcodeCommand } from './zcode-command'

const execute = promisify(execFile)

// Where ZCode keeps the models the user set up (its v2 provider file) and its sign-in.
export function zcodeHome(home = os.homedir()): string {
  return path.join(home, '.zcode')
}

// It has something to run on: a model provider the user set up, or a Z.ai sign-in.
export async function zcodeSignedIn(home?: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const dir = zcodeHome(home)
  const providers = env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim() || path.join(dir, 'v2', 'provider_config.json')
  const found = await Promise.all([providers, path.join(dir, 'v2', 'credentials.json')].map((file) => access(file).then(() => true, () => false)))
  return found.some(Boolean)
}

// What runs ZCode: the zcode on PATH, or else the desktop app's own runtime, which puts no zcode on
// PATH. The app runs its agent as its zcode.cjs under its Electron as Node, and keeps RunAsNode on
// for it (docs/runtime-tools/agent-electron-node-runtime.md in ZCode); path is the script then.
export type ZCodeRuntime = { path: string; command: string; leadingArgs: string[]; env: Record<string, string>; infoPlist?: string }

// The desktop app's executable, script and built-in provider file, per platform; its Windows
// installer may be pointed anywhere, so only its two default places are looked in.
type DesktopRuntime = { executable: string; script: string; builtinProviders: string; infoPlist?: string }
export function desktopRuntimes(platform: NodeJS.Platform, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): DesktopRuntime[] {
  if (platform === 'darwin') {
    return ['/Applications', path.join(home, 'Applications')].map((dir) => {
      const contents = path.join(dir, 'ZCode.app', 'Contents')
      const resources = path.join(contents, 'Resources')
      return {
        executable: path.join(contents, 'MacOS', 'ZCode'),
        script: path.join(resources, 'glm', 'zcode.cjs'),
        builtinProviders: path.join(resources, 'config', 'provider', 'zcode-builtin.json'),
        infoPlist: path.join(contents, 'Info.plist')
      }
    })
  }
  if (platform === 'win32') {
    const roots = [env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles].filter((dir): dir is string => Boolean(dir))
    return roots.map((root) => {
      const resources = path.win32.join(root, 'ZCode', 'resources')
      return { executable: path.win32.join(root, 'ZCode', 'ZCode.exe'), script: path.win32.join(resources, 'glm', 'zcode.cjs'), builtinProviders: path.win32.join(resources, 'config', 'provider', 'zcode-builtin.json') }
    })
  }
  return []
}

export async function findZCode(pathEnv: string, platform: NodeJS.Platform, desktops = desktopRuntimes(platform), home = os.homedir(), env: NodeJS.ProcessEnv = process.env): Promise<ZCodeRuntime | null> {
  const onPath = await findOnPath('zcode', pathEnv, platform)
  if (onPath) return { path: onPath, command: onPath, leadingArgs: [], env: {} }
  for (const { executable, script, builtinProviders, infoPlist } of desktops) {
    const found = await Promise.all([access(executable, platform === 'win32' ? constants.F_OK : constants.X_OK), access(script), access(builtinProviders)].map((check) => check.then(() => true, () => false)))
    if (!found.every(Boolean)) continue
    // Its script looks for the built-in provider file beside itself, where the app keeps none: the
    // app names it, and then has to name the user's own provider file too (both or neither).
    const personal = env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim() || path.join(zcodeHome(home), 'v2', 'provider_config.json')
    return {
      path: script,
      command: executable,
      leadingArgs: [script],
      env: { ELECTRON_RUN_AS_NODE: '1', ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: builtinProviders, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: personal },
      ...(infoPlist ? { infoPlist } : {})
    }
  }
  return null
}

export async function requireZCode(): Promise<ZCodeRuntime> {
  const runtime = await findZCode(process.env.PATH ?? '', process.platform)
  if (!runtime) throw new Rejection('zcode-cli-missing', '未找到 ZCode，请安装 ZCode 桌面版或 zcode-app-cli 后重新检测')
  return runtime
}

async function zcodeVersion(runtime: ZCodeRuntime): Promise<string | null> {
  await refreshActiveAgentProxy()
  try {
    // A Windows shim only a shell could run throws here; it goes unasked.
    const launch = launchFile(runtime.command, [...runtime.leadingArgs, '--version'], { ...buildActiveAgentChildEnv('zcode'), ...runtime.env })
    const pending = execute(launch.file, launch.args, { env: launch.env, timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true })
    // Some Windows launchers wait for the end of their input before exiting.
    pending.child.stdin?.end()
    return parseVersion((await pending).stdout)
  } catch {
    return null
  }
}

// Its sign-in is left to the environment check, which asks zcodeSignedIn.
export async function detectZCode(pathEnv: string, platform: NodeJS.Platform, desktops?: DesktopRuntime[]): Promise<AgentDetection> {
  const runtime = await findZCode(pathEnv, platform, desktops)
  if (!runtime) return { status: 'missing', version: null, path: null, signedIn: null }
  if (runtime.infoPlist) {
    // Running the bundle executable for --version makes macOS register an app launch.
    const result = await execute('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-expect', 'string', '-o', '-', runtime.infoPlist], { timeout: 1500, maxBuffer: 8192 }).catch(() => null)
    return { status: 'ok', version: result?.stdout.trim() || null, path: runtime.path, signedIn: null }
  }
  const version = await zcodeVersion(runtime)
  return version ? { status: 'ok', version, path: runtime.path, signedIn: null } : { status: 'unknown', version: null, path: runtime.path, signedIn: null, problem: 'probe-failed' }
}

// Its models, from a session it opens and never keeps: one with no message is not saved.
export async function zcodeCatalog(cwd: string): Promise<ChatCatalog | null> {
  const runtime = await requireZCode()
  const command = zcodeCommand({ providerSessionId: null, resume: false, handoffPath: null, extraProjects: [] })
  return probeChatCatalog(new ZCodeAppServer('catalog', { cwd, extraDirs: [], resume: null }, true), { command: runtime.command, args: [...runtime.leadingArgs, ...command.args], env: runtime.env }, cwd, undefined, 'zcode')
}

// Z.ai ships ZCode as a desktop app, whose runtime findZCode runs; on its own the CLI comes only from
// source or from zcode-app-cli, a community package of the same runtime.
export function zcodeInstallation(platform: NodeJS.Platform): AgentCliInstallation | null {
  return { agent: 'zcode', shell: platform === 'win32' ? 'powershell' : 'bash', command: 'npm install -g zcode-app-cli@latest' }
}
