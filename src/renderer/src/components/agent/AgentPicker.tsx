import type { ReactNode } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import { Icon } from '../Icon'
import type { Option } from '../ui/Select'
import { cn } from '../../lib/cn'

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

function Choices({ section }: { section: AgentPickerSection }) {
  return (
    <DropdownMenu.RadioGroup
      className="agent-picker-options"
      value={section.value}
      onValueChange={section.onChange}
    >
      {section.options.map((option) => (
        <DropdownMenu.RadioItem
          key={option.value}
          value={option.value}
          disabled={section.disabled}
          className={cn('sel-opt', option.value === section.value && 'sel-active')}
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
  )
}

/**
 * One bare prompt-bar chip that opens upward. The composer sits at the bottom of a
 * narrow panel that often touches the window edge, so menus grow up, never sideways.
 */
function PickerMenu({
  section,
  text,
  disabled,
  className,
  children,
}: {
  section: AgentPickerSection
  text: string
  disabled: boolean
  className?: string
  children?: ReactNode
}) {
  return (
    <DropdownMenu.Root onOpenChange={section.onOpenChange}>
      <DropdownMenu.Trigger
        className={cn('sel-btn agent-picker', className)}
        disabled={disabled}
        aria-label={section.label}
        title={text}
      >
        <span className="sel-value">{text}</span>
        <span className="sel-chev">
          <Icon name="chev" size={12} />
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={cn('sel-pop agent-picker-menu', className && `${className}-menu`)}
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-busy={section.loading || undefined}
        >
          <DropdownMenu.Label className={cn('sel-label', section.description && 'sel-label-help')}>
            {section.label}
          </DropdownMenu.Label>
          <Status section={section} />
          {!section.loading && <Choices section={section} />}
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/**
 * Model and reasoning effort as two chips. Effort gets its own menu because some
 * harnesses expose six levels, which no longer fit beside a long model list.
 */
export function AgentPicker({
  model,
  effort,
  disabled,
}: {
  model: AgentPickerSection
  effort?: AgentPickerSection
  disabled: boolean
}) {
  // Effort only shows once it has a real value; a placeholder chip would be noise.
  const effortText =
    effort &&
    (effort.displayValue ?? effort.options.find((option) => option.value === effort.value)?.label)
  return (
    <>
      <PickerMenu section={model} text={sectionText(model)} disabled={disabled || !!model.disabled}>
        {!model.loading && model.options.length > 0 && model.notice && (
          <div className="sel-description" role="status">
            {model.notice}
          </div>
        )}
        {!model.loading && model.action && <Action action={model.action} />}
        {model.description && <Help text={model.description} label={model.descriptionLabel} />}
      </PickerMenu>
      {effort && effortText && (
        <PickerMenu
          section={effort}
          text={effortText}
          disabled={disabled || !!effort.disabled}
          className="agent-effort"
        />
      )}
    </>
  )
}
