import { agentDescriptor, unattendedPermission, type AgentKind, type ChatPermissionMode } from '@antumi/protocol'

// What a group chat member starts in until the user picks: the mode its agent asks least in, so the
// discussion does not keep stopping for approval. Staying read-only is the discussion's rule. Core
// picks the same for a client that sends no mode.
export function initialMemberMode(agent: AgentKind, offered: readonly ChatPermissionMode[]): ChatPermissionMode {
  if (offered.includes('bypass')) return 'bypass'
  return unattendedPermission(agent, 'acceptEdits', offered) ?? agentDescriptor(agent).discussionMode
}

// The mode a member goes with: the user's pick while its agent and model still offer it.
export function memberMode(agent: AgentKind, offered: readonly ChatPermissionMode[], picked: ChatPermissionMode | null | undefined): ChatPermissionMode {
  return picked && offered.includes(picked) ? picked : initialMemberMode(agent, offered)
}
