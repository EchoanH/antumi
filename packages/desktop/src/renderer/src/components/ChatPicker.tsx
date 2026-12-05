import { t } from '../i18n'
import type { ChatModel } from '@antumi/protocol'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { ContextMenu, type MenuPoint } from './ContextMenu'
import { CheckIcon, ChevronDownIcon } from './icons'

// `icon`: a mark before the label, in the menu and on the button, as an agent's.
export type PickerOption = { value: string; label: string; description?: string | null; suffix?: string; disabled?: boolean; icon?: ReactNode }
export type PickerSize = 'large' | 'field'

// What a model takes and what it costs, where its agent tells: "1M · 0.12x".
export function modelMeta(model: Pick<ChatModel, 'contextWindow' | 'costRate'>): string | undefined {
  const window = model.contextWindow ? model.contextWindow >= 1_000_000 ? `${Math.round(model.contextWindow / 1_000_000)}M` : `${Math.round(model.contextWindow / 1000)}K` : null
  const parts = [window, model.costRate].filter(Boolean)
  return parts.length ? parts.join(' · ') : undefined
}

// A choice in the composer's toolbar: its value as a small button as wide as its words, and a menu
// above it. A native select is as wide as its longest option, which left most values far from their
// arrow.
function PickerShell({ id, label, spoken, tone, disabled, title, align, placement = 'above', size, iconOnly = false, value, onClose, children }: {
  id?: string
  label: string
  // The button's name for a screen reader, which cannot see the value's colour or suffix.
  spoken: string
  tone?: string
  disabled: boolean
  title?: string
  align: 'start' | 'end'
  // Above in the composer, where below is the rest of it; below for one at the top of a panel.
  placement?: 'above' | 'below'
  // Large: as tall as a button, for a row of buttons rather than the composer's toolbar. Field: as
  // large, and as wide as its form, for a labelled field in a dialog or editor.
  size?: PickerSize
  // A toolbar button showing only the value's icon, named by its tooltip.
  iconOnly?: boolean
  value: ReactNode
  onClose?: () => void
  children: (close: () => void) => ReactNode
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<MenuPoint | null>(null)
  const close = useCallback(() => {
    setAt(null)
    onClose?.()
  }, [onClose])
  const open = () => {
    const box = button.current?.getBoundingClientRect()
    if (box) setAt({ x: align === 'end' ? box.right : box.left, y: placement === 'above' ? box.top : box.bottom + 4 })
  }
  return (
    <>
      <button
        id={id}
        ref={button}
        type="button"
        className={iconOnly ? 'tool-button' : 'chat-picker'}
        data-tone={tone}
        data-size={size}
        data-tooltip={iconOnly && !at ? spoken : undefined}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={spoken}
        title={title}
        disabled={disabled}
        onClick={() => (at ? close() : open())}
      >
        {iconOnly ? value : <><span className="chat-picker-value">{value}</span><ChevronDownIcon /></>}
      </button>
      {at && (
        <ContextMenu at={at} align={align} above={placement === 'above'} trigger={button.current} width={size === 'field' ? button.current?.getBoundingClientRect().width : undefined} label={label} onClose={close}>
          {children(close)}
        </ContextMenu>
      )}
    </>
  )
}

export function PickerItem({ option, checked, onSelect }: { option: PickerOption; checked: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      className="menu-item chat-picker-item"
      disabled={option.disabled}
      onClick={onSelect}
    >
      {option.icon && <span className="chat-picker-icon" aria-hidden="true">{option.icon}</span>}
      <span className="chat-picker-item-text">
        <span className="chat-picker-item-line">
          <span className="chat-picker-item-label" title={option.label}>{option.label}</span>
          {option.suffix && <span className="chat-picker-item-suffix">{option.suffix}</span>}
        </span>
        {option.description && <span className="chat-picker-item-description" title={option.description}>{option.description}</span>}
      </span>
      {checked && <span className="menu-check"><CheckIcon /></span>}
    </button>
  )
}

// One setting: its options listed with what each means, the current one checked.
export function ChatPicker({ id, label, value, placeholder, options, onChange, disabled = false, title, tone, align = 'start', placement, size, iconOnly = false, search, footer }: {
  id?: string
  label: string
  value: string | null
  placeholder: string
  options: readonly PickerOption[]
  onChange: (value: string) => void
  disabled?: boolean
  title?: string
  // Colours the value, as the permission mode does for plan and bypass.
  tone?: string
  align?: 'start' | 'end'
  placement?: 'above' | 'below'
  size?: PickerSize
  // Only the picked option's icon on the button; every option then needs one.
  iconOnly?: boolean
  search?: { label: string; empty: string }
  // What else the menu offers below the choices, as a folder picker beside recent projects.
  footer?: (close: () => void) => ReactNode
}) {
  const picked = options.find((option) => option.value === value)
  const current = picked?.label ?? placeholder
  const shown = iconOnly ? picked?.icon : picked?.icon ? <><span className="chat-picker-icon" aria-hidden="true">{picked.icon}</span>{current}</> : current
  return (
    <PickerShell id={id} label={label} spoken={`${label}：${current}`} tone={tone} disabled={disabled} title={title} align={align} placement={placement} size={size} iconOnly={iconOnly} value={shown}>
      {(close) => (
        <>
          <div className="chat-picker-heading">{label}</div>
          <PickerChoices options={options} value={value} search={search} onSelect={(next) => {
            close()
            if (next !== value) onChange(next)
          }} />
          {footer && <><div className="menu-separator" role="separator" />{footer(close)}</>}
        </>
      )}
    </PickerShell>
  )
}

function PickerChoices({ options, value, search, onSelect }: {
  options: readonly PickerOption[]
  value: string | null
  search?: { label: string; empty: string }
  onSelect: (value: string) => void
}) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const shown = search && needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options
  return <>
    {search && <input
      className="input menu-search"
      data-menu-search
      aria-label={search.label}
      placeholder={search.label}
      value={query}
      onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
        event.preventDefault()
        const first = shown.find((option) => !option.disabled)
        if (first) onSelect(first.value)
      }}
    />}
    {shown.map((option) => <PickerItem key={option.value} option={option} checked={option.value === value} onSelect={() => onSelect(option.value)} />)}
    {search && shown.length === 0 && <p className="menu-note">{search.empty}</p>}
  </>
}

export type ModelOption = PickerOption & { efforts: readonly PickerOption[] }

export function ChatModelMenu({ models, model, effort, switching, efforts, onPickModel, onEffort }: {
  models: readonly ModelOption[]
  model: string | null
  effort: string | null
  switching: string | null
  efforts: readonly PickerOption[]
  onPickModel: (option: ModelOption) => void
  onEffort: (effort: string) => void
}) {
  return (
    <>
      <div className="chat-picker-scroll" data-menu-scroll="">
        <div className="chat-picker-heading">{t('AgentModelPicker.model')}</div>
        {models.map((option) => (
          <PickerItem
            key={option.value}
            option={option}
            checked={option.value === (switching ?? model)}
            onSelect={() => onPickModel(option)}
          />
        ))}
      </div>
      {efforts.length > 0 && (
        <div className="chat-picker-efforts">
          <div className="chat-picker-heading">{t('ChatPicker.reasoningEffort_373')}</div>
          <div className="chat-picker-chips">
            {efforts.map((each) => (
              <button
                key={each.value}
                type="button"
                role="menuitemradio"
                aria-checked={switching === null && each.value === effort}
                className="chat-picker-chip"
                disabled={switching !== null}
                onClick={() => {
                  if (each.value !== effort) onEffort(each.value)
                }}
              >
                {each.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  )
}

// The model and how hard it thinks, as one button: "Opus 5.5 · 高". Its menu puts the models
// in their own scroller above a fixed effort footer so a long list cannot scroll or shake the chips.
// Picking a model that has efforts keeps the menu open for them.
export function ChatModelPicker({ models, model, effort, onModel, onEffort, disabled = false, title, tone, align = 'end', placement, size }: {
  models: readonly ModelOption[]
  model: string | null
  effort: string | null
  onModel: (model: string) => void
  onEffort: (effort: string) => void
  disabled?: boolean
  title?: string
  tone?: string
  align?: 'start' | 'end'
  placement?: 'above' | 'below'
  size?: PickerSize
}) {
  // A switch a running agent has yet to confirm: its efforts show, but wait for it.
  const [picked, setPicked] = useState<string | null>(null)
  const switching = picked !== null && picked !== model ? picked : null
  const shown = models.find((each) => each.value === (switching ?? model))
  const efforts = shown?.efforts ?? []
  const modelLabel = models.find((each) => each.value === model)?.label ?? t('ChatPicker.defaultModel')
  const effortLabel = models.find((each) => each.value === model)?.efforts.find((each) => each.value === effort)?.label ?? null
  const forget = useCallback(() => setPicked(null), [])
  return (
    <PickerShell
      label={t('ChatPicker.modelAndReasoningEffort')}
      spoken={t('ChatPicker.model', { modelLabel: modelLabel, value2: effortLabel ? t('ChatPicker.reasoningEffort', { effortLabel: effortLabel }) : '' })}
      tone={tone}
      disabled={disabled}
      title={title}
      align={align}
      placement={placement}
      size={size}
      value={<>{modelLabel}{effortLabel && <span className="chat-picker-suffix"> · {effortLabel}</span>}</>}
      onClose={forget}
    >
      {(close) => (
        <ChatModelMenu
          models={models}
          model={model}
          effort={effort}
          switching={switching}
          efforts={efforts}
          onPickModel={(option) => {
            if (option.efforts.length === 0) close()
            else setPicked(option.value)
            if (option.value !== model) onModel(option.value)
          }}
          onEffort={onEffort}
        />
      )}
    </PickerShell>
  )
}
