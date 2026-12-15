import type { ChatCatalog, ChatModel, ModelProvider } from '@antumi/protocol'
import { resolveEffectiveModelChoice, resolveModel, type ModelChoice } from '../agent-models'
import { t } from '../i18n'
import { effortLabel } from './ChatOptionsBar'
import { ChatModelPicker, ChatPicker, modelMeta, type ModelOption } from './ChatPicker'

export type MemberModelTarget = {
  modelProvider?: string
  model?: string
  effort?: string
}

export type MemberModelState =
  | { kind: 'provider-unavailable'; savedModel: string | null }
  | { kind: 'loading'; savedModel: string | null }
  | { kind: 'catalog-unavailable'; savedModel: string | null }
  | {
      kind: 'model-unavailable'
      savedModel: string
      defaultModel: ChatModel | undefined
      catalog: ChatCatalog
    }
  | {
      kind: 'ready'
      savedModel: string | null
      defaultModel: ChatModel | undefined
      modelId: string | undefined
      effort: string | undefined
      catalog: ChatCatalog
    }

// Distinguishes loading, missing provider, unreadable catalog, and a confirmed retired/unavailable
// saved model so saved IDs remain visible until the user explicitly picks default or another model.
export function resolveMemberModelState({
  catalog,
  model,
  effort,
  modelProvider,
  provider,
  providersSupported,
  defaultSelection
}: {
  catalog: ChatCatalog | null | undefined
  model?: string
  effort?: string
  modelProvider?: string
  provider: ModelProvider | null
  providersSupported: boolean
  defaultSelection?: ModelChoice
}): MemberModelState {
  const savedModel = model?.trim() || null
  if (providersSupported && Boolean(modelProvider) && !provider) {
    return { kind: 'provider-unavailable', savedModel }
  }
  if (catalog === undefined) {
    return { kind: 'loading', savedModel }
  }
  if (catalog === null || catalog.models.length === 0) {
    return { kind: 'catalog-unavailable', savedModel }
  }
  if (savedModel) {
    const explicit = resolveModel(catalog, { model: savedModel, effort })
    if (explicit.modelId === undefined) {
      return { kind: 'model-unavailable', savedModel, defaultModel: explicit.defaultModel, catalog }
    }
    return { kind: 'ready', savedModel, defaultModel: explicit.defaultModel, modelId: explicit.modelId, effort: explicit.effort, catalog }
  }
  const { defaultModel, modelId, effort: resolvedEffort } = resolveModel(
    catalog,
    resolveEffectiveModelChoice({ effort }, defaultSelection)
  )
  return { kind: 'ready', savedModel: null, defaultModel, modelId, effort: resolvedEffort, catalog }
}

export function applyMemberModelChoice<T extends MemberModelTarget>(
  member: T,
  value: string,
  catalog: ChatCatalog
): T {
  if (!value) {
    return { ...member, model: undefined, effort: undefined }
  }
  const next = catalog.models.find((each) => each.id === value)
  if (!next) return member
  return {
    ...member,
    model: next.id,
    effort: member.effort && next.efforts.includes(member.effort) ? member.effort : undefined
  }
}

function toModelOptions(catalog: ChatCatalog): ModelOption[] {
  return catalog.models.map((each) => ({
    value: each.id,
    label: each.label,
    description: each.description,
    suffix: modelMeta(each),
    efforts: each.efforts.map((one) => ({ value: one, label: effortLabel(one) }))
  }))
}

export function DiscussionMemberModelPicker<T extends MemberModelTarget>({
  member,
  catalog,
  provider,
  providersSupported,
  defaultSelection,
  disabled = false,
  placement,
  onChange
}: {
  member: T
  catalog: ChatCatalog | null | undefined
  provider: ModelProvider | null
  providersSupported: boolean
  defaultSelection?: ModelChoice
  disabled?: boolean
  placement?: 'above' | 'below'
  onChange: (next: T) => void
}) {
  const state = resolveMemberModelState({
    catalog,
    model: member.model,
    effort: member.effort,
    modelProvider: member.modelProvider,
    provider,
    providersSupported,
    defaultSelection
  })

  if (state.kind === 'provider-unavailable') {
    if (state.savedModel) {
      return (
        <ChatPicker
          label={t('AgentModelPicker.model')}
          value={state.savedModel}
          placeholder={state.savedModel}
          tone="warning"
          title={t('ProviderPicker.unavailableHint')}
          placement={placement}
          align="start"
          disabled={disabled}
          options={[
            {
              value: state.savedModel,
              label: state.savedModel,
              description: t('ProviderPicker.unavailable'),
              disabled: true
            },
            { value: '', label: t('AgentModelPicker.agentDefaultModel') }
          ]}
          onChange={(value) => {
            if (!value) onChange({ ...member, model: undefined, effort: undefined })
          }}
        />
      )
    }
    return (
      <ChatPicker
        label={t('AgentModelPicker.model')}
        value=""
        placeholder={t('ProviderPicker.unavailable')}
        title={t('ProviderPicker.unavailableHint')}
        placement={placement}
        align="start"
        options={[]}
        disabled
        onChange={() => {}}
      />
    )
  }

  if (state.kind === 'loading') {
    return (
      <span className="chat-options-note muted" title={t('AgentModelPicker.loadingModels')}>
        {state.savedModel ? `${state.savedModel} \u00b7 ${t('AgentModelPicker.loadingModels')}` : t('AgentModelPicker.loadingModels')}
      </span>
    )
  }

  if (state.kind === 'catalog-unavailable') {
    if (state.savedModel) {
      return (
        <ChatPicker
          label={t('AgentModelPicker.model')}
          value={state.savedModel}
          placeholder={state.savedModel}
          tone="warning"
          title={t('DiscussionPresets.modelUnverifiedHint')}
          placement={placement}
          align="start"
          disabled={disabled}
          options={[
            {
              value: state.savedModel,
              label: state.savedModel,
              description: t('DiscussionPresets.modelUnverified'),
              disabled: true
            },
            { value: '', label: t('AgentModelPicker.agentDefaultModel') }
          ]}
          onChange={(value) => {
            if (!value) onChange({ ...member, model: undefined, effort: undefined })
          }}
        />
      )
    }
    return <span className="chat-options-note muted">{defaultSelection?.model ?? t('ChatPicker.defaultModel')}</span>
  }

  const catalogOptions = toModelOptions(state.catalog)
  const defaultLabel = defaultSelection?.model
    ? (state.catalog.models.find((each) => each.id === defaultSelection.model)?.label ?? defaultSelection.model)
    : (state.defaultModel?.label ?? t('ChatPicker.defaultModel'))

  if (state.kind === 'model-unavailable') {
    return (
      <ChatModelPicker
        align="start"
        placement={placement}
        tone="warning"
        title={t('DiscussionPresets.modelUnavailableHint')}
        disabled={disabled}
        model={state.savedModel}
        effort={null}
        models={[
          {
            value: state.savedModel,
            label: state.savedModel,
            suffix: t('DiscussionPresets.modelUnavailable'),
            description: t('DiscussionPresets.modelUnavailableHint'),
            disabled: true,
            efforts: []
          },
          {
            value: '',
            label: t('AgentModelPicker.agentDefaultModel'),
            description: defaultLabel,
            efforts: []
          },
          ...catalogOptions
        ]}
        onModel={(value) => onChange(applyMemberModelChoice(member, value, state.catalog))}
        onEffort={(effort) => onChange({ ...member, effort })}
      />
    )
  }

  const unlistedDefault = !state.savedModel && defaultSelection?.model && !state.modelId ? defaultSelection.model : null
  const unlistedEffort = unlistedDefault ? (member.effort ?? defaultSelection?.effort ?? null) : null
  return (
    <ChatModelPicker
      align="start"
      placement={placement}
      disabled={disabled}
      model={unlistedDefault ?? state.modelId ?? state.defaultModel?.id ?? null}
      effort={unlistedDefault ? unlistedEffort : state.effort ?? null}
      models={[
        ...(unlistedDefault
          ? [{
              value: unlistedDefault,
              label: unlistedDefault,
              description: t('AgentModelPicker.unlisted'),
              disabled: true,
              efforts: unlistedEffort ? [{ value: unlistedEffort, label: effortLabel(unlistedEffort) }] : []
            }]
          : []),
        ...(state.savedModel
          ? [{
              value: '',
              label: t('AgentModelPicker.agentDefaultModel'),
              description: defaultLabel,
              efforts: []
            }]
          : []),
        ...catalogOptions
      ]}
      onModel={(value) => onChange(applyMemberModelChoice(member, value, state.catalog))}
      onEffort={(effort) => onChange({ ...member, effort })}
    />
  )
}
