import { AgentProfileFields, DiscussionPresetFields, SquadMember, type AgentProfile, type DiscussionPreset, type Squad, type SquadFields } from '@antumi/protocol'
import { t } from './i18n'

const MemberFields = SquadMember.omit({ profile: true })

function copyName(name: string, records: readonly { name: string }[], limit: number): string {
  const used = new Set(records.map((record) => record.name.toLocaleLowerCase()))
  const suffix = t('ConfigurationCopy.suffix')
  const segments = new Intl.Segmenter().segment(name.replace(/[\uD800-\uDFFF]/gu, '\uFFFD'))
  for (let number = 1; ; number++) {
    const ending = number === 1 ? suffix : suffix + t('ConfigurationCopy.number', { number })
    let prefix = ''
    for (const { segment } of segments) {
      if (prefix.length + segment.length + ending.length > limit) break
      prefix += segment
    }
    const candidate = prefix.trimEnd() + ending
    if (!used.has(candidate.toLocaleLowerCase())) return candidate
  }
}

export function agentProfileCopySeed(profile: AgentProfile, profiles: readonly AgentProfile[]): AgentProfileFields {
  return AgentProfileFields.parse({ ...profile, name: copyName(profile.name, profiles, 60) })
}

export function squadCopySeed(squad: Squad, squads: readonly Squad[], createId: () => string = () => crypto.randomUUID()): SquadFields {
  const members = squad.members.map((member) => MemberFields.parse({ ...member, id: createId() }))
  const leaderIndex = squad.members.findIndex((member) => member.id === squad.leaderId)
  return {
    name: copyName(squad.name, squads, 200),
    description: squad.description,
    instructions: squad.instructions,
    members,
    leaderId: members[leaderIndex]!.id
  }
}

export function discussionPresetCopySeed(preset: DiscussionPreset, presets: readonly DiscussionPreset[]): DiscussionPresetFields {
  return DiscussionPresetFields.parse({
    ...preset,
    name: copyName(preset.name, presets, 200),
    members: preset.members.map((member) => ({ ...member }))
  })
}
