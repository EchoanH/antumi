import type { AgentKind } from '@antumi/protocol'
import { resolveModel, useAgentCatalog } from '../agent-models'
import { useCore, useDiscussionMemberModesSupported, useDiscussionModelProvidersSupported } from '../core-store'
import { defaultMemberName, type DiscussionMemberDraft } from '../discussions'
import { localized, t, tr } from '../i18n'
import { agentLabel } from '../labels'
import { providerFor } from '../model-provider-choice'
import { ChatPicker } from './ChatPicker'
import { DiscussionMemberModePicker } from './DiscussionMemberModePicker'
import { DiscussionMemberModelPicker } from './DiscussionMemberModelPicker'
import { AgentIcon, ArrowDownIcon, ArrowUpIcon, CloseIcon } from './icons'
import { ProviderPicker } from './ProviderPicker'

const ROLE_HINTS = localized(() => ([t('DiscussionDraft.supporter'), t('DiscussionDraft.opponent'), t('DiscussionDraft.focusOnSecurityAndRisk'), t('DiscussionDraft.focusOnPerformanceAndCost'), t('DiscussionDraft.critic')]))

// One member of a group chat being set up, in a new group chat or a saved config.
export function DiscussionMemberRow({ member, index, agents, chair, chairGroup, author, busy, removable, order, onChange, onRemove, onChair }: {
  member: DiscussionMemberDraft
  index: number
  agents: readonly AgentKind[]
  chair: boolean
  // Each page's chair radios are a group of their own.
  chairGroup: string
  // A review's chair is its author, and the others review.
  author: boolean
  busy: boolean
  removable: boolean
  // Only where the order is the user's to change.
  order?: { count: number; onMove: (to: number) => void }
  onChange: (next: DiscussionMemberDraft) => void
  onRemove: () => void
  onChair: () => void
}) {
  const providersSupported = useDiscussionModelProvidersSupported()
  const modesSupported = useDiscussionMemberModesSupported()
  const providers = useCore((state) => state.modelProviders)
  // A saved config can name an agent this machine no longer has.
  const memberAgents = agents.includes(member.agent) ? agents : [member.agent, ...agents]
  const provider = providersSupported ? providerFor(providers, member.modelProvider, member.agent) : null
  const catalog = useAgentCatalog(member.agent, true, provider, providersSupported ? member.modelProvider : undefined)
  const { model } = resolveModel(catalog, { model: member.model, effort: member.effort })
  const shownName = member.name ?? defaultMemberName(member.agent, member.model ?? null)
  const letter = <span className="discussion-draft-index">{String.fromCharCode(65 + index)}</span>
  return (
    <li className={order ? 'discussion-draft-member discussion-preset-member' : 'discussion-draft-member'}>
      {order ? (
        <span className="discussion-preset-order">
          {letter}
          <span className="discussion-preset-move">
            <button type="button" className="icon-button" aria-label={`${t('DiscussionPresets.moveUp')} (${shownName})`} data-tooltip={t('DiscussionPresets.moveUp')} disabled={busy || index === 0} onClick={() => order.onMove(index - 1)}>
              <ArrowUpIcon />
            </button>
            <button type="button" className="icon-button" aria-label={`${t('DiscussionPresets.moveDown')} (${shownName})`} data-tooltip={t('DiscussionPresets.moveDown')} disabled={busy || index === order.count - 1} onClick={() => order.onMove(index + 1)}>
              <ArrowDownIcon />
            </button>
          </span>
        </span>
      ) : letter}
      <div className="discussion-draft-config">
        <ChatPicker
          label="Agent"
          value={member.agent}
          placeholder="Agent"
          disabled={busy}
          options={memberAgents.map((agent) => ({
            value: agent,
            label: agentLabel(agent),
            icon: <AgentIcon agent={agent} />,
            ...(!agents.includes(agent) ? { description: t('AgentPicker.notInstalled') } : {})
          }))}
          onChange={(value) => {
            const agent = memberAgents.find((each) => each === value)
            if (agent) onChange({ ...member, agent, modelProvider: undefined, model: undefined, effort: undefined })
          }}
        />
        {providersSupported && (
          <span className="discussion-draft-provider">
            <ProviderPicker
              agent={member.agent}
              value={member.modelProvider ?? null}
              disabled={busy}
              onChange={(modelProvider) => onChange({ ...member, modelProvider: modelProvider ?? undefined, model: undefined, effort: undefined })}
            />
          </span>
        )}
        <DiscussionMemberModelPicker
          member={member}
          catalog={catalog}
          provider={provider}
          providersSupported={providersSupported}
          disabled={busy}
          onChange={onChange}
        />
        {modesSupported && (
          <DiscussionMemberModePicker
            agent={member.agent}
            model={model}
            onProvider={Boolean(provider)}
            loading={catalog === undefined}
            value={member.permissionMode}
            disabled={busy}
            onChange={(permissionMode) => onChange({ ...member, permissionMode })}
          />
        )}
      </div>
      <label className="discussion-draft-chair" data-tooltip={author ? t('DiscussionDraft.theAuthorWritesTheDraft') : t('DiscussionDraft.theChairSummarizesWhenTheDiscussionEnds')}>{tr(author ? 'DiscussionDraft.author' : 'DiscussionDraft.chair', { value1: <input type="radio" name={chairGroup} checked={chair} disabled={busy} onChange={onChair} /> })}</label>
      <button type="button" className="icon-button" aria-label={t('DiscussionDraft.removeMember', { value1: index + 1 })} data-tooltip={t('ChatQuoteCards.remove')} disabled={busy || !removable} onClick={onRemove}>
        <CloseIcon />
      </button>
      <div className="discussion-draft-voice">
        {/* The name is what @ picks the member by: the @ says so where no head row does. */}
        <label className="discussion-draft-name" data-tooltip={t('DiscussionDraft.nameForMentions')}>
          <span aria-hidden="true">@</span>
          <input
            aria-label={t('DiscussionDraft.memberSNameUsedToMentionThem', { value1: index + 1 })}
            value={shownName}
            maxLength={60}
            disabled={busy}
            onChange={(event) => onChange({ ...member, name: event.target.value })}
            onBlur={() => { if (member.name !== null && !member.name.trim()) onChange({ ...member, name: null }) }}
          />
        </label>
        <input
          className="discussion-draft-role"
          aria-label={t('DiscussionDraft.memberSPositionOrPerspective', { value1: index + 1 })}
          placeholder={t('DiscussionDraft.optionalEG', { value1: ROLE_HINTS[index % ROLE_HINTS.length] })}
          value={member.role}
          maxLength={2000}
          disabled={busy}
          onChange={(event) => onChange({ ...member, role: event.target.value })}
        />
      </div>
    </li>
  )
}
