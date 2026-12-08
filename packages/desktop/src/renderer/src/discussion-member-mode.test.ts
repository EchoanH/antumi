import { describe, expect, it } from 'vitest'
import { startModes } from '@antumi/protocol'
import { initialMemberMode, memberMode } from './discussion-member-mode'

describe('group chat member modes', () => {
  it('starts in bypass where offered, else the careful unattended mode, else the read-only mode', () => {
    expect(initialMemberMode('claude', startModes('claude', undefined))).toBe('bypass')
    expect(initialMemberMode('codex', startModes('codex', undefined))).toBe('bypass')
    expect(initialMemberMode('kiro', startModes('kiro', undefined))).toBe('acceptEdits')
    expect(initialMemberMode('hermes', startModes('hermes', undefined))).toBe('auto')
    expect(initialMemberMode('cursor', startModes('cursor', undefined))).toBe('bypass')
    expect(initialMemberMode('cursor', startModes('cursor', undefined).filter((mode) => mode !== 'bypass'))).toBe('readOnly')
  })

  it('keeps a pick while it is offered, and goes back to the initial mode once it is not', () => {
    expect(memberMode('claude', startModes('claude', undefined), 'plan')).toBe('plan')
    expect(memberMode('kiro', startModes('kiro', undefined), 'bypass')).toBe('acceptEdits')
    expect(memberMode('claude', startModes('claude', undefined), null)).toBe('bypass')
  })
})
