import { useEffect } from 'react'
import { ChatPermissionMode, startModes, type AgentKind, type ChatModel } from '@antumi/protocol'
import { t } from '../i18n'
import { memberMode } from '../discussion-member-mode'
import { modeDescription, modeOptions, modeTone, useAgentBackend } from './ChatOptionsBar'
import { ChatPicker } from './ChatPicker'

// A group chat member's permission mode, of those its agent and model offer before a start. The pick
// settles to the member's initial mode once it is not offered, so what the form holds is what it sends.
export function DiscussionMemberModePicker({ agent, model, onProvider, loading, value, disabled, placement, onChange }: {
  agent: AgentKind
  model: ChatModel | undefined
  onProvider: boolean
  // While the model list loads the modes it offers are not known yet: nothing settles.
  loading: boolean
  value: ChatPermissionMode | undefined
  disabled: boolean
  placement?: 'above' | 'below'
  onChange: (mode: ChatPermissionMode) => void
}) {
  const backend = useAgentBackend(agent, onProvider)
  const offered = startModes(agent, model, backend, onProvider)
  const mode = memberMode(agent, offered, value)
  useEffect(() => {
    if (!loading && value !== mode) onChange(mode)
  }, [loading, value, mode, onChange])
  return (
    <ChatPicker
      label={t('ChatHandoff.permissionMode')}
      value={mode}
      placeholder={t('ChatHandoff.permissionMode')}
      placement={placement}
      options={modeOptions(agent, offered)}
      tone={modeTone(mode)}
      title={modeDescription(agent, mode) ?? undefined}
      disabled={disabled}
      onChange={(next) => {
        const picked = ChatPermissionMode.safeParse(next)
        if (picked.success) onChange(picked.data)
      }}
    />
  )
}
