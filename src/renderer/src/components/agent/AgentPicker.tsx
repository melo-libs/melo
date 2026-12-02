import type { ReactNode } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import { Icon } from '../Icon'
import type { Option } from '../ui/Select'
import { cn } from '../../lib/cn'
import type { AgentProvider } from '@shared/types/agent'

/** One choice inside the picker, described the way a standalone Select would be. */
export interface AgentPickerSection {
  label: string
  value: string
  options: Option<string>[]
  displayValue?: string
  placeholder?: string
  loading?: boolean
  emptyText?: string
  notice?: string
  disabled?: boolean
  description?: string
  descriptionLabel?: string
  action?: { label: string; onSelect(): void; closeOnSelect?: boolean }
  onChange?(value: string): void
  onOpenChange?(open: boolean): void
}

export interface AgentPickerHarness {
  label: string
  value: AgentProvider
  options: Option<AgentProvider>[]
  disabled: boolean
  onChange(value: AgentProvider): void
  settings: { label: string; onSelect(): void }
}

function sectionText(section: AgentPickerSection) {
  return (
    section.displayValue ??
    section.options.find((option) => option.value === section.value)?.label ??
    section.placeholder ??
    ''
  )
}

function Help({ text, label }: { text: string; label?: string }) {
  return (
    <Tooltip.Provider delayDuration={300}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <DropdownMenu.Item
            className="sel-help"
            aria-label={label ?? text}
            onSelect={(event) => event.preventDefault()}
          >
            <Icon name="info" size={14} />
          </DropdownMenu.Item>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            className="sel-help-tooltip"
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={12}
          >
            {text}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}

function Status({ section }: { section: AgentPickerSection }) {
  if (section.loading)
    return (
      <div className="sel-loading" role="status">
        <span className="sel-spinner" aria-hidden="true" />
        {section.emptyText}
      </div>
    )
  if (!section.options.length && section.emptyText)
    return (
      <div className="sel-description" role="status">
        {section.emptyText}
      </div>
    )
  return null
}

function Action({ action }: { action: NonNullable<AgentPickerSection['action']> }) {
  return (
    <DropdownMenu.Item
      className="sel-opt agent-picker-action"
      onSelect={(event) => {
        if (action.closeOnSelect === false) event.preventDefault()
        action.onSelect()
      }}
    >
      {action.label}
    </DropdownMenu.Item>
  )
}

/**
 * The composer's single run picker: model and reasoning effort up front, the
 * harness one level down. Keeping them behind one trigger leaves the prompt bar
 * with a single quiet control instead of a row of settings.
 */
export function AgentPicker({
  icon,
  model,
  effort,
  harness,
  disabled,
}: {
  icon: ReactNode
  model: AgentPickerSection
  effort?: AgentPickerSection
  harness: AgentPickerHarness
  disabled: boolean
}) {
  const modelText = sectionText(model)
  // Effort only joins the trigger once it has a real value; a placeholder there would be noise.
  const effortText =
    effort &&
    (effort.displayValue ?? effort.options.find((option) => option.value === effort.value)?.label)
  const currentHarness = harness.options.find((option) => option.value === harness.value)
  return (
    <DropdownMenu.Root onOpenChange={model.onOpenChange}>
      <DropdownMenu.Trigger
        className="sel-btn agent-picker"
        disabled={disabled}
        aria-label={model.label}
        title={[currentHarness?.label, modelText, effortText].filter(Boolean).join(' · ')}
      >
        <span className="sel-icon">{icon}</span>
        <span className="sel-value">{modelText}</span>
        {effortText && <span className="agent-picker-effort">{effortText}</span>}
        <span className="sel-chev">
          <Icon name="chev" size={12} />
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="sel-pop agent-picker-menu"
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-busy={model.loading || undefined}
        >
          <DropdownMenu.Label className={cn('sel-label', model.description && 'sel-label-help')}>
            {model.label}
          </DropdownMenu.Label>
          <Status section={model} />
          {!model.loading && (
            <DropdownMenu.RadioGroup value={model.value} onValueChange={model.onChange}>
              {model.options.map((option) => (
                <DropdownMenu.RadioItem
                  key={option.value}
                  value={option.value}
                  disabled={model.disabled}
                  className={cn('sel-opt', option.value === model.value && 'sel-active')}
                >
                  <span className="sel-option-label">
                    <span className="sel-option-text">{option.label}</span>
                  </span>
                  <span className="sel-ck">
                    <Icon name="tick" size={14} />
                  </span>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          )}
          {!model.loading && model.options.length > 0 && model.notice && (
            <div className="sel-description" role="status">
              {model.notice}
            </div>
          )}
          {!model.loading && model.action && <Action action={model.action} />}
          {model.description && <Help text={model.description} label={model.descriptionLabel} />}
          {effort && (
            <>
              <DropdownMenu.Separator className="sel-separator" />
              <div className="agent-picker-effort-row">
                <DropdownMenu.Label className="agent-picker-effort-label">
                  {effort.label}
                </DropdownMenu.Label>
                {effort.options.length > 0 && !effort.loading ? (
                  <DropdownMenu.RadioGroup
                    className="agent-picker-segments"
                    value={effort.value}
                    onValueChange={effort.onChange}
                  >
                    {effort.options.map((option) => (
                      <DropdownMenu.RadioItem
                        key={option.value}
                        value={option.value}
                        disabled={effort.disabled}
                        className="agent-picker-segment"
                        // Keep the menu open so the effort can be compared and changed in place.
                        onSelect={(event) => event.preventDefault()}
                      >
                        {option.label}
                      </DropdownMenu.RadioItem>
                    ))}
                  </DropdownMenu.RadioGroup>
                ) : (
                  <span className="agent-picker-effort-value">{effortText}</span>
                )}
              </div>
            </>
          )}
          <DropdownMenu.Separator className="sel-separator" />
          <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger
              className="sel-opt agent-picker-harness"
              disabled={harness.disabled}
              aria-label={harness.label}
            >
              <span className="sel-option-label">
                {currentHarness?.icon && <span className="sel-icon">{currentHarness.icon}</span>}
                <span className="sel-option-text">{currentHarness?.label}</span>
              </span>
              <span className="sel-chev">
                <Icon name="chev" size={12} />
              </span>
            </DropdownMenu.SubTrigger>
            <DropdownMenu.Portal>
              <DropdownMenu.SubContent
                className="sel-pop agent-picker-menu agent-picker-sub"
                sideOffset={6}
                collisionPadding={12}
              >
                <DropdownMenu.Label className="sel-label">{harness.label}</DropdownMenu.Label>
                <DropdownMenu.RadioGroup
                  value={harness.value}
                  onValueChange={(value) => {
                    const option = harness.options.find((item) => item.value === value)
                    if (option) harness.onChange(option.value)
                  }}
                >
                  {harness.options.map((option) => (
                    <DropdownMenu.RadioItem
                      key={option.value}
                      value={option.value}
                      className={cn('sel-opt', option.value === harness.value && 'sel-active')}
                    >
                      <span className="sel-option-label">
                        {option.icon && <span className="sel-icon">{option.icon}</span>}
                        <span className="sel-option-text">{option.label}</span>
                      </span>
                      <span className="sel-ck">
                        <Icon name="tick" size={14} />
                      </span>
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.RadioGroup>
                <DropdownMenu.Separator className="sel-separator" />
                <DropdownMenu.Item className="sel-opt" onSelect={harness.settings.onSelect}>
                  {harness.settings.label}
                </DropdownMenu.Item>
              </DropdownMenu.SubContent>
            </DropdownMenu.Portal>
          </DropdownMenu.Sub>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
