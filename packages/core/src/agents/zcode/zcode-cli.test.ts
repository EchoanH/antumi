import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { desktopRuntimes, detectZCode, findZCode } from './zcode-cli'

describe('finding ZCode', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'zcode-cli-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  async function executable(file: string, contents = ''): Promise<string> {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, contents)
    await chmod(file, 0o755)
    return file
  }

  it('runs the desktop app\'s script under its Electron as Node when no zcode is on PATH', async () => {
    const [app] = desktopRuntimes('darwin', root).slice(-1)
    if (!app) throw new Error('no place for the app')
    await executable(app.executable)
    await executable(app.script)
    await executable(app.builtinProviders)
    expect(await findZCode(path.join(root, 'bin'), 'darwin', [app], root, {})).toEqual({
      path: app.script, command: app.executable, leadingArgs: [app.script],
      env: { ELECTRON_RUN_AS_NODE: '1', ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: app.builtinProviders, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: path.join(root, '.zcode', 'v2', 'provider_config.json') },
      infoPlist: path.join(root, 'Applications', 'ZCode.app', 'Contents', 'Info.plist')
    })
  })

  it.runIf(process.platform === 'darwin')('detects the macOS app without running it, even without a version', async () => {
    const [app] = desktopRuntimes('darwin', root).slice(-1)
    if (!app?.infoPlist) throw new Error('no place for the app metadata')
    await executable(app.executable, '#!/bin/sh\n/usr/bin/touch "$0.started"\nprintf "9.9.9\\n"\n')
    await executable(app.script)
    await executable(app.builtinProviders)
    await writeFile(app.infoPlist, '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>4.0.0</string></dict></plist>')
    const pathEnv = path.join(root, 'bin')
    expect(await detectZCode(pathEnv, 'darwin', [app])).toEqual({ status: 'ok', version: '4.0.0', path: app.script, signedIn: null })
    await rm(app.infoPlist)
    expect(await detectZCode(pathEnv, 'darwin', [app])).toEqual({ status: 'ok', version: null, path: app.script, signedIn: null })
    await expect(access(`${app.executable}.started`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('prefers the zcode on PATH to the desktop app', async () => {
    const [app] = desktopRuntimes('darwin', root).slice(-1)
    if (!app) throw new Error('no place for the app')
    await executable(app.executable)
    await executable(app.script)
    const cli = await executable(path.join(root, 'bin', 'zcode'))
    expect(await findZCode(path.join(root, 'bin'), 'darwin', [app])).toEqual({ path: cli, command: cli, leadingArgs: [], env: {} })
  })

  it('finds nothing in an app without its runtime and built-in provider file', async () => {
    const [app] = desktopRuntimes('darwin', root).slice(-1)
    if (!app) throw new Error('no place for the app')
    await executable(app.executable)
    await executable(app.script)
    expect(await findZCode(path.join(root, 'bin'), 'darwin', [app])).toBeNull()
  })

  it('looks where each platform\'s installer puts the app', () => {
    expect(desktopRuntimes('darwin', '/Users/me').map((each) => each.script)).toEqual([
      '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs',
      '/Users/me/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs'
    ])
    expect(desktopRuntimes('win32', 'C:\\Users\\me', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ProgramFiles: 'C:\\Program Files' })).toEqual([
      { executable: 'C:\\Users\\me\\AppData\\Local\\Programs\\ZCode\\ZCode.exe', script: 'C:\\Users\\me\\AppData\\Local\\Programs\\ZCode\\resources\\glm\\zcode.cjs', builtinProviders: 'C:\\Users\\me\\AppData\\Local\\Programs\\ZCode\\resources\\config\\provider\\zcode-builtin.json' },
      { executable: 'C:\\Program Files\\ZCode\\ZCode.exe', script: 'C:\\Program Files\\ZCode\\resources\\glm\\zcode.cjs', builtinProviders: 'C:\\Program Files\\ZCode\\resources\\config\\provider\\zcode-builtin.json' }
    ])
    expect(desktopRuntimes('linux', '/home/me')).toEqual([])
  })
})
