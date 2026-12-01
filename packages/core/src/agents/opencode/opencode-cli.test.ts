import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectOpenCode, opencodeApi, opencodeCompatible, parseOpenCodeModels } from './opencode-cli'

let root: string
const executable = (body: string) => writeFileSync(path.join(root, 'opencode'), `#!${process.execPath}\n${body}`, { mode: 0o755 })

beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-opencode-cli-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('OpenCode CLI', () => {
  it('takes version 2 and later, whose config and ACP Antumi speaks', () => {
    expect(opencodeCompatible('2.1.1')).toBe(true)
    expect(opencodeCompatible('10.0.0')).toBe(true)
    expect(opencodeCompatible('1.18.31')).toBe(false)
    expect(opencodeCompatible(null)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('finds it on the path and tells an old release from a ready one', async () => {
    expect(await detectOpenCode(root, process.platform)).toEqual({ status: 'missing', version: null, path: null, signedIn: null })
    executable("console.log('1.18.31')")
    expect(await detectOpenCode(root, process.platform)).toMatchObject({ status: 'unknown', version: '1.18.31', path: path.join(root, 'opencode'), problem: 'incompatible-version' })
    executable("process.exit(1)")
    expect(await detectOpenCode(root, process.platform)).toMatchObject({ status: 'unknown', problem: 'probe-failed' })
    executable("console.log('2.1.1')")
    expect(await detectOpenCode(root, process.platform)).toMatchObject({ status: 'ok', version: '2.1.1' })
  })

  it('reads the enabled models from its API as its session names them, with their effort levels', () => {
    const listed = JSON.stringify({ location: { directory: '/work' }, data: [
      { providerID: 'opencode', id: 'big-pickle', name: 'Big Pickle', enabled: true, variants: [] },
      { providerID: 'opencode', id: 'glm-5.3-flash-free', name: 'GLM-5.3-Flash Free', enabled: true, variants: [{ id: 'low' }, { id: 'high' }] },
      { providerID: 'github-copilot', id: 'gpt-6', name: 'GPT-6', enabled: false, variants: [] }
    ] })
    expect(parseOpenCodeModels(listed)).toEqual({ models: [
      { id: 'opencode/big-pickle', label: 'opencode/Big Pickle', description: null, efforts: [], isDefault: false },
      { id: 'opencode/glm-5.3-flash-free', label: 'opencode/GLM-5.3-Flash Free', description: null, efforts: ['low', 'high', 'default'], isDefault: false }
    ] })
    expect(parseOpenCodeModels('not json')).toBeNull()
    expect(parseOpenCodeModels(JSON.stringify({ data: [] }))).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('asks its API through a private server in the session\'s folder, and says why it refused', async () => {
    const pathEnv = process.env.PATH
    process.env.PATH = `${root}${path.delimiter}${pathEnv ?? ''}`
    try {
      executable(`const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.1'); process.exit(0) }
if (args.includes('/commit')) process.exit(0)
if (args.includes('/gone')) { console.log(JSON.stringify({ _tag: 'MessageNotFoundError', message: 'Message not found: msg_x' })); console.error('HTTP 404 Not Found'); process.exit(1) }
console.log(JSON.stringify({ args, cwd: process.cwd(), autoupdate: process.env.OPENCODE_DISABLE_AUTOUPDATE }))`)
      expect(await opencodeApi('POST', '/api/session/ses_1/revert/stage', root, { messageID: 'msg_1', files: true })).toEqual({
        args: ['api', '--standalone', 'POST', '/api/session/ses_1/revert/stage', '--data', '{"messageID":"msg_1","files":true}'], cwd: realpathSync(root), autoupdate: '1'
      })
      expect(await opencodeApi('POST', '/commit', root)).toBeNull()
      await expect(opencodeApi('GET', '/gone', root)).rejects.toThrow('Message not found: msg_x')
    } finally {
      process.env.PATH = pathEnv
    }
  })
})
