import { t } from '../i18n'
import type { ChatCatalog } from '@antumi/protocol'
import { resolveModel, type ModelChoice } from '../agent-models'
import { ChatModelPicker, ChatPicker, modelMeta, type PickerSize } from './ChatPicker'
import { effortLabel } from './ChatOptionsBar'
import { RefreshIcon } from './icons'

// The button names what runs, while the menu distinguishes a saved choice from its default.
export function AgentModelPicker({ catalog, choice, defaultSelection, onChange, size, placement = 'below', align = 'start', disabled = false, onRefresh, refreshing = false, refreshFailed = false }: {
  catalog: ChatCatalog | null | undefined
  choice: ModelChoice
  defaultSelection?: ModelChoice
  onChange: (next: ModelChoice) => void
  size?: PickerSize
  placement?: 'above' | 'below'
  align?: 'start' | 'end'
  disabled?: boolean
  onRefresh?: () => void
  refreshing?: boolean
  refreshFailed?: boolean
}) {
  const selectedModel = choice.model ?? defaultSelection?.model
  const selectedEffort = choice.effort ?? (choice.model ? undefined : defaultSelection?.effort)
  const { defaultModel, modelId, effort } = resolveModel(catalog, { model: selectedModel, effort: selectedEffort })
  // An unlisted model still starts under its saved name.
  const unlisted = selectedModel && !modelId ? selectedModel : null
  const current = selectedModel ?? defaultModel?.id
  const listed = (catalog?.models ?? []).map((each) => ({ value: each.id, label: each.label, description: each.description, suffix: modelMeta(each), efforts: each.efforts.map((one) => ({ value: one, label: effortLabel(one) })) }))
  const defaultLabel = defaultSelection?.model
    ? listed.find((each) => each.value === defaultSelection.model)?.label ?? defaultSelection.model
    : defaultModel?.label
  const canPick = listed.length > 0 || Boolean(choice.model || choice.effort)
  const picker = !canPick && !current
    ? <ChatPicker label={t('AgentModelPicker.model')} value="" placeholder={catalog === undefined || refreshing ? t('AgentModelPicker.loadingModels') : t('AgentModelPicker.agentDefaultModel')} options={[]} disabled size={size} onChange={() => {}} />
    : <ChatModelPicker
        models={unlisted ? [{ value: unlisted, label: unlisted, description: t('AgentModelPicker.unlisted'), disabled: !choice.model, efforts: selectedEffort ? [{ value: selectedEffort, label: effortLabel(selectedEffort) }] : [] }, ...listed] : listed}
        model={choice.model ?? null}
        resolvedModel={current ?? null}
        defaultChoice={{ label: t('AgentModelPicker.defaultOption'), description: defaultLabel }}
        onDefault={() => onChange({})}
        effort={(unlisted ? selectedEffort : effort) ?? null}
        size={size}
        placement={placement}
        align={align}
        disabled={disabled || !canPick}
        onModel={(model) => {
          const efforts = catalog?.models.find((each) => each.id === model)?.efforts ?? []
          onChange({ model, ...(choice.effort && efforts.includes(choice.effort) ? { effort: choice.effort } : {}) })
        }}
        onEffort={(next) => onChange({ ...(choice.model ? { model: choice.model } : {}), effort: next })}
      />
  if (!onRefresh || disabled) return picker
  const refreshLabel = t(refreshing ? 'AgentModelPicker.refreshingModels' : refreshFailed ? 'AgentModelPicker.refreshFailed' : 'AgentModelPicker.refreshModels')
  return (
    <div className="agent-model-picker-row">
      {picker}
      <button
        type="button"
        className="tool-button"
        disabled={refreshing}
        aria-busy={refreshing || undefined}
        data-tone={refreshFailed && !refreshing ? 'warning' : undefined}
        aria-label={refreshLabel}
        title={refreshLabel}
        onClick={onRefresh}
      >
        <RefreshIcon />
      </button>
    </div>
  )
}
