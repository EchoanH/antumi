import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AgentProfile, AgentProfileFields, DiscussionPreset, DiscussionPresetFields, Squad, SquadFields } from '@antumi/protocol'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { profileCopyDraftKey, readProfileDraft, saveProfileDraft, useAgentProfileDraft } from './agent-profile-drafts'
import { agentProfileCopySeed, discussionPresetCopySeed, squadCopySeed } from './configuration-copy'
import { setLocale } from './i18n'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const metadata = { id: id(1), archivedAt: 3, createdAt: 1, updatedAt: 2 }
const source = AgentProfile.parse({
  ...metadata, name: 'Builder', description: 'Implements changes', instructions: 'Run focused checks',
  agent: 'codex', model: 'configured-model', effort: 'high', modelProvider: 'gateway', capability: 'develop',
  delegationMode: 'acceptEdits', audience: 'both', callableProfiles: [id(2)], callableSquads: [id(3)]
})
const team = Squad.parse({
  ...metadata, name: 'Delivery', description: 'Build features', instructions: 'Ask the reviewer for sign-off',
  members: [
    { id: id(4), name: 'Build', agent: 'codex', model: 'inline-model', effort: 'low', modelProvider: 'gateway', capability: 'develop', role: 'Implement' },
    { id: id(5), name: 'Lead', agent: 'claude', profileId: source.id, profile: source, role: 'Review' }
  ],
  leaderId: id(5)
})

afterEach(() => setLocale('zh-CN'))

it.each([
  { skills: null, mcpServers: null },
  { skills: [], mcpServers: [] },
  { skills: [{ repo: 'local', skill: 'review' }], mcpServers: ['docs'] }
])('copies saved agent fields and keeps tools as $skills / $mcpServers', (tools) => {
  const profile = { ...source, ...tools }
  const fields = agentProfileCopySeed(profile, [profile])
  expect(fields).toEqual({ ...AgentProfileFields.parse(profile), name: 'Builder（副本）' })
  expect(fields).not.toHaveProperty('id')
  expect(fields).not.toHaveProperty('archivedAt')
  fields.callableProfiles?.pop()
  expect(profile.callableProfiles).toEqual([id(2)])
})

it('counts active and archived names case-insensitively and keeps the full localized suffix', () => {
  setLocale('en')
  const existing = [
    { ...source, name: 'bUiLdEr (COPY)', archivedAt: null },
    { ...source, name: 'BUILDER (copy) 2' }
  ]
  expect(agentProfileCopySeed(source, existing).name).toBe('Builder (copy) 3')
  const name = 'a'.repeat(52) + '😀😀😀😀'
  const longSource = { ...source, name }
  const first = agentProfileCopySeed(longSource, [])
  const second = agentProfileCopySeed(longSource, [{ ...source, name: first.name.toUpperCase() }])
  expect(first.name).toBe('a'.repeat(52) + ' (copy)')
  expect(second.name).toBe('a'.repeat(51) + ' (copy) 2')
  expect(AgentProfileFields.safeParse(second).success).toBe(true)

  setLocale('zh-CN')
  const longTeam = { ...team, name: 'a'.repeat(195) + '😀😀a' }
  const firstTeam = squadCopySeed(longTeam, [])
  const secondTeam = squadCopySeed(longTeam, [{ ...team, name: firstTeam.name.toUpperCase() }])
  expect(firstTeam.name).toBe('a'.repeat(195) + '（副本）')
  expect(secondTeam.name).toBe('a'.repeat(195) + '（副本）2')
  expect(SquadFields.safeParse(secondTeam).success).toBe(true)
})

it('copies the team roster in order with fresh IDs and the same leader relationship', () => {
  let next = 10
  const fields = squadCopySeed(team, [team], () => id(next++))
  const [developer, leader] = fields.members
  expect(SquadFields.safeParse(fields).success).toBe(true)
  expect(fields).toEqual({
    name: 'Delivery（副本）', description: team.description, instructions: team.instructions,
    members: [{ ...team.members[0], id: id(10) }, { ...team.members[1], id: id(11), profile: undefined }],
    leaderId: id(11)
  })
  expect(developer?.profileId).toBeUndefined()
  expect(leader).not.toHaveProperty('profile')
  expect(team.members[1]?.profile).toEqual(source)
})

const copyKey = profileCopyDraftKey(source.id)
const draftKeys = [copyKey, source.id, 'new:blank', 'new:reviewer']

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  draftKeys.forEach((key) => saveProfileDraft(key, null))
})
afterEach(() => vi.unstubAllGlobals())

it('recovers only the selected draft and starts a fresh copy after cancellation', () => {
  const seed = agentProfileCopySeed(source, [source])
  const renderDraft = (props: { profile?: AgentProfile; seed?: AgentProfileFields; template?: string; copyFrom?: string }) => {
    function Draft() {
      const { fields } = useAgentProfileDraft(props.profile ?? null, props.seed ?? null, props.template, 'claude', props.copyFrom)
      return createElement('span', null, fields.name)
    }
    return renderToStaticMarkup(createElement(Draft))
  }
  expect(renderDraft({})).toBe('<span></span>')
  for (const [index, key] of draftKeys.entries()) saveProfileDraft(key, { ...seed, name: `Draft ${index}` })
  expect(renderDraft({ seed, copyFrom: source.id })).toContain('Draft 0')
  expect(renderDraft({ profile: source })).toContain('Draft 1')
  expect(renderDraft({})).toContain('Draft 2')
  expect(renderDraft({ seed, template: 'reviewer' })).toContain('Draft 3')
  saveProfileDraft(copyKey, null)
  expect(renderDraft({ seed, copyFrom: source.id })).toContain(seed.name)
  expect(readProfileDraft(source.id)?.name).toBe('Draft 1')
})

it('copies saved group chat configs with unique localized names, preserves member order and settings, and leaves the source untouched', () => {
  const preset = DiscussionPreset.parse({
    id: id(20),
    name: '架构评审',
    description: '多模型联合评审',
    members: [
      { agent: 'claude', modelProvider: 'gateway', model: 'claude-sonnet', effort: 'high', name: 'Security', role: 'Check security' },
      { agent: 'codex', model: 'gpt-5', effort: 'medium', name: 'Architect', role: 'Check architecture' }
    ],
    chair: 1,
    format: 'review',
    maxRounds: 4,
    anonymous: true,
    requirements: 'Focus on correctness and rollback safety.',
    createdAt: 10,
    updatedAt: 20
  })

  const copied = discussionPresetCopySeed(preset, [preset])
  expect(DiscussionPresetFields.safeParse(copied).success).toBe(true)
  expect(copied).toEqual({
    name: '架构评审（副本）',
    description: '多模型联合评审',
    members: [
      { agent: 'claude', modelProvider: 'gateway', model: 'claude-sonnet', effort: 'high', name: 'Security', role: 'Check security' },
      { agent: 'codex', model: 'gpt-5', effort: 'medium', name: 'Architect', role: 'Check architecture' }
    ],
    chair: 1,
    format: 'review',
    maxRounds: 4,
    anonymous: true,
    requirements: 'Focus on correctness and rollback safety.'
  })
  copied.members[0]!.role = 'Changed'
  expect(preset.members[0]?.role).toBe('Check security')

  setLocale('en')
  const longPreset = { ...preset, name: 'a'.repeat(191) + '😀😀😀' }
  const first = discussionPresetCopySeed(longPreset, [])
  const second = discussionPresetCopySeed(longPreset, [{ ...preset, name: first.name.toUpperCase() }])
  expect(first.name).toBe('a'.repeat(191) + '😀 (copy)')
  expect(second.name).toBe('a'.repeat(191) + ' (copy) 2')
  expect(DiscussionPresetFields.safeParse(second).success).toBe(true)
})
