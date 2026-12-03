import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setLocale } from './i18n'
import { checkStatusText } from './environment-text'

beforeEach(() => setLocale('zh-CN'))
afterEach(() => setLocale('zh-CN'))

describe('checkStatusText', () => {
  it('labels the current version clearly when an installed CLI is too old', () => {
    const check = { tool: 'opencode' as const, status: 'unknown' as const, problem: 'incompatible-version' as const, version: '1.19.6', path: '/home/.opencode/bin/opencode', signedIn: null }
    expect(checkStatusText(check)).toBe('需要 OpenCode ≥2.0（当前 1.19.6）')
    setLocale('en')
    expect(checkStatusText(check)).toBe('Requires OpenCode ≥2.0 (current 1.19.6)')
  })

  it('omits empty parentheses when an outdated CLI has no version string', () => {
    const check = { tool: 'opencode' as const, status: 'unknown' as const, problem: 'incompatible-version' as const, version: null, path: '/home/.opencode/bin/opencode', signedIn: null }
    expect(checkStatusText(check)).toBe('需要 OpenCode ≥2.0')
    expect(checkStatusText({ ...check, problem: 'probe-failed' })).toBe('已找到，版本未知')
  })
})
