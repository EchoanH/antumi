import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeTestNodeCommand } from '../../test-node-command'
import { qoderAccounts, qodercnAccounts } from './qoder-account'

describe('Qoder Global & Qoder CN account isolation', () => {
  let root: string
  let bin: string
  let ownGlobal: string
  let ownCn: string

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-qoder-acct-'))
    bin = path.join(root, 'bin')
    ownGlobal = path.join(root, 'own-global')
    ownCn = path.join(root, 'own-cn')
    mkdirSync(bin, { recursive: true })
    mkdirSync(path.join(ownGlobal, '.auth'), { recursive: true })
    mkdirSync(path.join(ownGlobal, 'skills', 'global-skill'), { recursive: true })
    writeFileSync(path.join(ownGlobal, '.auth', 'cred.json'), '{"scope":"global"}')
    writeFileSync(path.join(ownGlobal, 'settings.json'), '{"edition":"global"}')
    writeFileSync(path.join(ownGlobal, 'skills', 'global-skill', 'SKILL.md'), '# Global')

    mkdirSync(path.join(ownCn, '.auth'), { recursive: true })
    mkdirSync(path.join(ownCn, 'skills', 'cn-skill'), { recursive: true })
    writeFileSync(path.join(ownCn, '.auth', 'cred.json'), '{"scope":"cn"}')
    writeFileSync(path.join(ownCn, 'settings.json'), '{"edition":"cn"}')
    writeFileSync(path.join(ownCn, 'skills', 'cn-skill', 'SKILL.md'), '# CN')

    vi.spyOn(os, 'homedir').mockReturnValue(root)
    vi.stubEnv('PATH', bin)
    vi.stubEnv('QODER_CLI_BIN', '')
    vi.stubEnv('QODERCN_CLI_BIN', '')
    vi.stubEnv('QODER_CONFIG_DIR', ownGlobal)
    vi.stubEnv('QODERCN_CONFIG_DIR', ownCn)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch (error) {
      if (process.platform !== 'win32' || !(error instanceof Error && 'code' in error && error.code === 'EPERM')) throw error
    }
  })

  it('uses distinct config env vars and never shares .auth, settings.json, or cross-edition entries', async () => {
    const acctGlobal = path.join(root, 'managed-global')
    const acctCn = path.join(root, 'managed-cn')

    expect(qoderAccounts.env(acctGlobal)).toEqual({ QODER_CONFIG_DIR: acctGlobal })
    expect(qodercnAccounts.env(acctCn)).toEqual({ QODERCN_CONFIG_DIR: acctCn })

    await qoderAccounts.prepare(acctGlobal)
    await qodercnAccounts.prepare(acctCn)

    // Each managed account links projects/ and skills/ ONLY from its own edition's home.
    expect(lstatSync(path.join(acctGlobal, 'projects')).isSymbolicLink()).toBe(true)
    expect(existsSync(path.join(acctGlobal, 'skills', 'global-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(path.join(acctGlobal, 'skills', 'cn-skill', 'SKILL.md'))).toBe(false)
    expect(existsSync(path.join(acctGlobal, '.auth'))).toBe(false)
    expect(existsSync(path.join(acctGlobal, 'settings.json'))).toBe(false)

    expect(lstatSync(path.join(acctCn, 'projects')).isSymbolicLink()).toBe(true)
    expect(existsSync(path.join(acctCn, 'skills', 'cn-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(path.join(acctCn, 'skills', 'global-skill', 'SKILL.md'))).toBe(false)
    expect(existsSync(path.join(acctCn, '.auth'))).toBe(false)
    expect(existsSync(path.join(acctCn, 'settings.json'))).toBe(false)
  })

  it('reads email or username fallback independently per edition and home', async () => {
    writeTestNodeCommand(
      bin,
      'qodercli',
      "const dir = process.env.QODER_CONFIG_DIR; console.log(JSON.stringify(dir === " + JSON.stringify(ownGlobal) + " ? { logged_in: true, version: '1.1.105', email: 'intl@example.com', username: 'intl' } : { logged_in: false, version: '1.1.105' }))"
    )
    writeTestNodeCommand(
      bin,
      'qoderclicn',
      "const dir = process.env.QODERCN_CONFIG_DIR; console.log(JSON.stringify(dir === " + JSON.stringify(ownCn) + " ? { logged_in: true, version: '1.1.105', username: 'cn-member' } : { logged_in: true, version: '1.1.105', email: 'second-cn@example.com' }))"
    )

    expect(await qoderAccounts.identity(undefined)).toEqual({ email: 'intl@example.com' })
    expect(await qoderAccounts.identity(path.join(root, 'empty-global'))).toEqual({ email: null })
    expect(await qodercnAccounts.identity(undefined)).toEqual({ email: 'cn-member' })
    expect(await qodercnAccounts.identity(path.join(root, 'other-cn'))).toEqual({ email: 'second-cn@example.com' })
  })

  it('logout removes only a managed folder .auth, never follows symlinks, and never touches default home', async () => {
    const managed = path.join(root, 'managed-logout')
    mkdirSync(path.join(managed, '.auth'), { recursive: true })
    writeFileSync(path.join(managed, '.auth', 'state.json'), '{}')

    const cmd = await qoderAccounts.authCommand!('logout', managed)
    execFileSync(cmd.command, [...cmd.args], { env: { ...process.env, ...cmd.env } })
    expect(existsSync(path.join(managed, '.auth'))).toBe(false)
    // User's real default homes remain untouched.
    expect(readFileSync(path.join(ownGlobal, '.auth', 'cred.json'), 'utf8')).toBe('{"scope":"global"}')
    expect(readFileSync(path.join(ownCn, '.auth', 'cred.json'), 'utf8')).toBe('{"scope":"cn"}')

    // Symlinked .auth must never be followed or wiped.
    const symlinkedHome = path.join(root, 'managed-symlink')
    mkdirSync(symlinkedHome, { recursive: true })
    symlinkSync(path.join(ownGlobal, '.auth'), path.join(symlinkedHome, '.auth'), 'junction')
    const symCmd = await qoderAccounts.authCommand!('logout', symlinkedHome)
    execFileSync(symCmd.command, [...symCmd.args], { env: { ...process.env, ...symCmd.env } })
    expect(readFileSync(path.join(ownGlobal, '.auth', 'cred.json'), 'utf8')).toBe('{"scope":"global"}')

    // Undefined home is a safe no-op.
    const noopCmd = await qodercnAccounts.authCommand!('logout', undefined)
    execFileSync(noopCmd.command, [...noopCmd.args], { env: { ...process.env, ...noopCmd.env } })
    expect(readFileSync(path.join(ownCn, '.auth', 'cred.json'), 'utf8')).toBe('{"scope":"cn"}')
  })
})
