import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  SCHEDULE_MIN_INTERVAL_MINUTES,
  type MissedPolicy,
  type ScheduledTask,
  type ScheduledTaskInput,
  type TaskSchedule,
} from '@shared/scheduledTasks'
import { IpcChannels } from '@shared/types/ipc'
import { agentCommand } from '../../store/agent'
import { Icon } from '../Icon'
import { Button } from '../ui/Button'
import { agentErrorText } from './agentError'
import { formatScheduleSummary, formatScheduleTimestamp, formatTimeOfDay } from './scheduleFormat'

type ScheduleKind = TaskSchedule['kind']

interface DraftTask {
  id?: string
  name: string
  prompt: string
  kind: ScheduleKind
  time: string
  weekdays: number[]
  everyMinutes: number
  runAtLocal: string
  missedPolicy: MissedPolicy
  enabled: boolean
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const
const INTERVAL_PRESETS = [15, 30, 60, 120, 360] as const

function toDateTimeLocal(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function emptyDraft(): DraftTask {
  return {
    name: '',
    prompt: '',
    kind: 'daily',
    time: '21:00',
    weekdays: [5],
    everyMinutes: 60,
    runAtLocal: toDateTimeLocal(Date.now() + 3_600_000),
    missedPolicy: 'run_once',
    enabled: true,
  }
}

function draftFromTask(task: ScheduledTask): DraftTask {
  const base = emptyDraft()
  base.id = task.id
  base.name = task.name
  base.prompt = task.prompt
  base.kind = task.schedule.kind
  base.missedPolicy = task.missedPolicy
  base.enabled = task.enabled
  if (task.schedule.kind === 'daily') {
    base.time = formatTimeOfDay(task.schedule.hour, task.schedule.minute)
  } else if (task.schedule.kind === 'weekly') {
    base.time = formatTimeOfDay(task.schedule.hour, task.schedule.minute)
    base.weekdays = [...task.schedule.weekdays]
  } else if (task.schedule.kind === 'interval') {
    base.everyMinutes = task.schedule.everyMinutes
  } else if (task.schedule.kind === 'once') {
    base.runAtLocal = toDateTimeLocal(task.schedule.runAt)
  }
  return base
}

function parseTime(value: string): { hour: number; minute: number } {
  const [h, m] = value.split(':').map(Number)
  return {
    hour: Number.isFinite(h) ? Math.min(23, Math.max(0, Math.floor(h))) : 9,
    minute: Number.isFinite(m) ? Math.min(59, Math.max(0, Math.floor(m))) : 0,
  }
}

export function AgentSchedules({
  workspaceRoot,
  onClose,
  onJump,
}: {
  workspaceRoot: string | null
  onClose(): void
  onJump(messageId: string): void
}) {
  const { t, i18n } = useTranslation()
  const [tasks, setTasks] = useState<ScheduledTask[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [draft, setDraft] = useState<DraftTask | null>(null)

  useEffect(() => {
    let active = true
    if (!workspaceRoot) {
      setTasks([])
      setLoading(false)
      return
    }
    setLoading(true)
    void agentCommand({ action: 'scheduled-list', workspaceRoot })
      .then((result) => {
        if (!active) return
        setTasks(result.scheduledTasks ?? [])
        setError('')
      })
      .catch((err) => {
        if (active) setError(agentErrorText(err instanceof Error ? err.message : String(err)))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    const stop = window.api.on(IpcChannels.OnAgentScheduledTasks, (payload) => {
      if (payload.workspaceRoot === workspaceRoot) setTasks(payload.tasks)
    })
    return () => {
      active = false
      stop()
    }
  }, [workspaceRoot])

  const startPreset = (preset: 'inbox' | 'digest' | 'research' | 'custom') => {
    setError('')
    const next = emptyDraft()
    if (preset === 'inbox') {
      next.name = t('agent.schedules.presets.inboxTitle')
      next.prompt = t('agent.schedules.presets.inboxPrompt')
      next.kind = 'daily'
      next.time = '21:00'
    } else if (preset === 'digest') {
      next.name = t('agent.schedules.presets.digestTitle')
      next.prompt = t('agent.schedules.presets.digestPrompt')
      next.kind = 'weekly'
      next.weekdays = [5]
      next.time = '17:00'
    } else if (preset === 'research') {
      next.name = t('agent.schedules.presets.researchTitle')
      next.prompt = t('agent.schedules.presets.researchPrompt')
      next.kind = 'daily'
      next.time = '09:00'
    }
    setDraft(next)
  }

  const submitDraft = async () => {
    if (!draft || !workspaceRoot || saving) return
    const name = draft.name.trim()
    const prompt = draft.prompt.trim()
    if (!name) {
      setError(t('agent.schedules.validationName'))
      return
    }
    if (!prompt) {
      setError(t('agent.schedules.validationPrompt'))
      return
    }
    let schedule: TaskSchedule
    if (draft.kind === 'daily') {
      schedule = { kind: 'daily', ...parseTime(draft.time) }
    } else if (draft.kind === 'weekly') {
      if (draft.weekdays.length === 0) {
        setError(t('agent.schedules.validationWeekdays'))
        return
      }
      schedule = { kind: 'weekly', weekdays: draft.weekdays, ...parseTime(draft.time) }
    } else if (draft.kind === 'interval') {
      schedule = {
        kind: 'interval',
        everyMinutes: Math.max(SCHEDULE_MIN_INTERVAL_MINUTES, Math.round(draft.everyMinutes)),
      }
    } else {
      const runAt = new Date(draft.runAtLocal).getTime()
      if (!Number.isFinite(runAt) || (draft.enabled && runAt <= Date.now())) {
        setError(t('agent.schedules.validationOnceFuture'))
        return
      }
      schedule = { kind: 'once', runAt }
    }
    const payload: ScheduledTaskInput = {
      ...(draft.id ? { id: draft.id } : {}),
      name,
      prompt,
      schedule,
      missedPolicy: draft.missedPolicy,
      enabled: draft.enabled,
    }
    setSaving(true)
    setError('')
    try {
      const result = await agentCommand({ action: 'scheduled-save', workspaceRoot, task: payload })
      if (result.scheduledTasks) setTasks(result.scheduledTasks)
      setDraft(null)
    } catch (err) {
      setError(agentErrorText(err instanceof Error ? err.message : String(err)))
    } finally {
      setSaving(false)
    }
  }

  const toggleTask = async (task: ScheduledTask) => {
    if (!workspaceRoot) return
    setError('')
    try {
      const result = await agentCommand({
        action: 'scheduled-toggle',
        workspaceRoot,
        taskId: task.id,
        enabled: !task.enabled,
      })
      if (result.scheduledTasks) setTasks(result.scheduledTasks)
    } catch (err) {
      setError(agentErrorText(err instanceof Error ? err.message : String(err)))
    }
  }

  const deleteTask = async (task: ScheduledTask) => {
    if (!workspaceRoot) return
    if (confirmDeleteId !== task.id) {
      setConfirmDeleteId(task.id)
      return
    }
    setConfirmDeleteId(null)
    setError('')
    try {
      const result = await agentCommand({
        action: 'scheduled-delete',
        workspaceRoot,
        taskId: task.id,
      })
      if (result.scheduledTasks) setTasks(result.scheduledTasks)
    } catch (err) {
      setError(agentErrorText(err instanceof Error ? err.message : String(err)))
    }
  }

  const runNow = async (task: ScheduledTask) => {
    if (!workspaceRoot) return
    setError('')
    try {
      await agentCommand({ action: 'scheduled-run-now', workspaceRoot, taskId: task.id })
      onClose()
    } catch (err) {
      setError(agentErrorText(err instanceof Error ? err.message : String(err)))
    }
  }

  const toggleWeekday = (day: number) => {
    if (!draft) return
    const next = draft.weekdays.includes(day)
      ? draft.weekdays.filter((item) => item !== day)
      : [...draft.weekdays, day].sort((a, b) => a - b)
    setDraft({ ...draft, weekdays: next })
  }

  return (
    <div
      className="agent-schedules"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          if (draft) setDraft(null)
          else onClose()
        }
      }}
    >
      <div className="agent-schedules-head">
        <button
          className="agent-quiet"
          aria-label={draft ? t('agent.schedules.cancel') : t('agent.schedules.back')}
          title={draft ? t('agent.schedules.cancel') : t('agent.schedules.back')}
          onClick={() => {
            setError('')
            if (draft) setDraft(null)
            else onClose()
          }}
        >
          <Icon name="arrowLeft" size={16} />
        </button>
        <strong className="agent-conversation-title">
          {draft
            ? t(draft.id ? 'agent.schedules.editTask' : 'agent.schedules.newTask')
            : t('agent.schedules.title')}
        </strong>
        {!draft && workspaceRoot && (
          <Button size="small" variant="primary" onClick={() => setDraft(emptyDraft())}>
            <Icon name="plus" size={14} />
            {t('agent.schedules.newTask')}
          </Button>
        )}
      </div>

      <div className="agent-schedules-body">
        {error && (
          <p className="agent-schedules-error" role="alert">
            {error}
          </p>
        )}

        {draft ? (
          <form
            className="agent-schedule-form"
            onSubmit={(event) => {
              event.preventDefault()
              void submitDraft()
            }}
          >
            {!draft.id && (
              <div className="agent-schedule-presets-inline">
                {(['inbox', 'digest', 'research'] as const).map((preset) => (
                  <button
                    type="button"
                    key={preset}
                    className="agent-schedule-chip"
                    onClick={() => startPreset(preset)}
                  >
                    {t(`agent.schedules.presets.${preset}Title`)}
                  </button>
                ))}
              </div>
            )}

            <label className="agent-schedule-field">
              <span>{t('agent.schedules.nameLabel')}</span>
              <input
                type="text"
                value={draft.name}
                maxLength={120}
                placeholder={t('agent.schedules.namePlaceholder')}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>

            <label className="agent-schedule-field">
              <span>{t('agent.schedules.promptLabel')}</span>
              <textarea
                rows={4}
                value={draft.prompt}
                maxLength={16000}
                placeholder={t('agent.schedules.promptPlaceholder')}
                onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
              />
            </label>

            <div className="agent-schedule-field">
              <span>{t('agent.schedules.frequencyLabel')}</span>
              <div className="agent-schedule-segments">
                {(['daily', 'weekly', 'interval', 'once'] as const).map((kind) => (
                  <button
                    type="button"
                    key={kind}
                    className="agent-schedule-segment"
                    data-active={draft.kind === kind || undefined}
                    onClick={() => setDraft({ ...draft, kind })}
                  >
                    {t(`agent.schedules.kind${kind[0].toUpperCase()}${kind.slice(1)}`)}
                  </button>
                ))}
              </div>
            </div>

            {(draft.kind === 'daily' || draft.kind === 'weekly') && (
              <label className="agent-schedule-field">
                <span>{t('agent.schedules.timeLabel')}</span>
                <input
                  type="time"
                  value={draft.time}
                  onChange={(event) => setDraft({ ...draft, time: event.target.value })}
                />
              </label>
            )}

            {draft.kind === 'weekly' && (
              <div className="agent-schedule-field">
                <span>{t('agent.schedules.weekdaysLabel')}</span>
                <div className="agent-schedule-weekdays">
                  {WEEKDAYS.map((day) => (
                    <button
                      type="button"
                      key={day}
                      className="agent-schedule-day"
                      data-active={draft.weekdays.includes(day) || undefined}
                      onClick={() => toggleWeekday(day)}
                    >
                      {t(`agent.schedules.weekdayShort.${day}`)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {draft.kind === 'interval' && (
              <div className="agent-schedule-field">
                <span>{t('agent.schedules.intervalLabel')}</span>
                <div className="agent-schedule-interval">
                  <div className="agent-schedule-presets-inline">
                    {INTERVAL_PRESETS.map((minutes) => (
                      <button
                        type="button"
                        key={minutes}
                        className="agent-schedule-chip"
                        data-active={draft.everyMinutes === minutes || undefined}
                        onClick={() => setDraft({ ...draft, everyMinutes: minutes })}
                      >
                        {minutes % 60 === 0
                          ? t('agent.schedules.summaryHours', { count: minutes / 60 })
                          : t('agent.schedules.summaryMinutes', { count: minutes })}
                      </button>
                    ))}
                  </div>
                  <div className="agent-schedule-interval-input">
                    <input
                      type="number"
                      min={SCHEDULE_MIN_INTERVAL_MINUTES}
                      max={10080}
                      value={draft.everyMinutes}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          everyMinutes: Number(event.target.value) || SCHEDULE_MIN_INTERVAL_MINUTES,
                        })
                      }
                    />
                    <span>{t('agent.schedules.minutesUnit')}</span>
                  </div>
                </div>
              </div>
            )}

            {draft.kind === 'once' && (
              <label className="agent-schedule-field">
                <span>{t('agent.schedules.runAtLabel')}</span>
                <input
                  type="datetime-local"
                  value={draft.runAtLocal}
                  onChange={(event) => setDraft({ ...draft, runAtLocal: event.target.value })}
                />
              </label>
            )}

            <div className="agent-schedule-field">
              <span>{t('agent.schedules.missedLabel')}</span>
              <div className="agent-schedule-segments">
                {(['run_once', 'skip'] as const).map((policy) => (
                  <button
                    type="button"
                    key={policy}
                    className="agent-schedule-segment"
                    data-active={draft.missedPolicy === policy || undefined}
                    onClick={() => setDraft({ ...draft, missedPolicy: policy })}
                  >
                    {t(
                      policy === 'run_once'
                        ? 'agent.schedules.missedRunOnce'
                        : 'agent.schedules.missedSkip',
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div className="agent-schedule-form-actions">
              <Button type="button" variant="secondary" onClick={() => setDraft(null)}>
                {t('agent.schedules.cancel')}
              </Button>
              <Button type="submit" variant="primary" disabled={saving}>
                {t('agent.schedules.save')}
              </Button>
            </div>
          </form>
        ) : loading ? null : tasks.length === 0 ? (
          <div className="agent-schedules-empty">
            <div className="agent-schedules-empty-copy">
              <Icon name="clock" size={20} />
              <h3>{t('agent.schedules.emptyTitle')}</h3>
              <p>{t('agent.schedules.emptyDescription')}</p>
            </div>
            <p className="agent-schedules-section-label">{t('agent.schedules.presetsHeading')}</p>
            <div className="agent-schedules-presets">
              {(['inbox', 'digest', 'research', 'custom'] as const).map((preset) => (
                <button
                  key={preset}
                  className="agent-schedule-preset-card"
                  onClick={() => startPreset(preset)}
                >
                  <strong>{t(`agent.schedules.presets.${preset}Title`)}</strong>
                  <span>{t(`agent.schedules.presets.${preset}Desc`)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="agent-schedules-list">
            {tasks.map((task) => (
              <div
                className="agent-schedule-card"
                key={task.id}
                data-disabled={!task.enabled || undefined}
              >
                <div className="agent-schedule-card-top">
                  <div className="agent-schedule-card-title">
                    {task.lastStatus && (
                      <span
                        className="agent-schedule-dot"
                        data-status={task.lastStatus}
                        title={t(`agent.schedules.status.${task.lastStatus}`)}
                      />
                    )}
                    <strong>{task.name}</strong>
                  </div>
                  <div className="agent-schedule-card-actions">
                    <button
                      className="agent-quiet"
                      aria-label={t('agent.schedules.runNow')}
                      title={t('agent.schedules.runNow')}
                      onClick={() => void runNow(task)}
                    >
                      <Icon name="play" size={14} />
                    </button>
                    <button
                      className="agent-quiet"
                      aria-label={t('agent.schedules.edit')}
                      title={t('agent.schedules.edit')}
                      onClick={() => {
                        setError('')
                        setDraft(draftFromTask(task))
                      }}
                    >
                      <Icon name="pencil" size={14} />
                    </button>
                    <button
                      className={
                        confirmDeleteId === task.id
                          ? 'agent-quiet agent-schedule-confirm-delete'
                          : 'agent-quiet'
                      }
                      aria-label={t(
                        confirmDeleteId === task.id
                          ? 'agent.schedules.confirmDelete'
                          : 'agent.schedules.delete',
                      )}
                      title={t(
                        confirmDeleteId === task.id
                          ? 'agent.schedules.confirmDelete'
                          : 'agent.schedules.delete',
                      )}
                      onBlur={() => {
                        if (confirmDeleteId === task.id) setConfirmDeleteId(null)
                      }}
                      onClick={() => void deleteTask(task)}
                    >
                      {confirmDeleteId === task.id ? (
                        t('agent.schedules.confirmDelete')
                      ) : (
                        <Icon name="trash" size={14} />
                      )}
                    </button>
                    <button
                      className="agent-schedule-switch"
                      role="switch"
                      aria-checked={task.enabled}
                      aria-label={t(
                        task.enabled ? 'agent.schedules.disable' : 'agent.schedules.enable',
                      )}
                      title={t(task.enabled ? 'agent.schedules.disable' : 'agent.schedules.enable')}
                      onClick={() => void toggleTask(task)}
                    >
                      <span />
                    </button>
                  </div>
                </div>
                <p className="agent-schedule-card-meta">
                  <span>{formatScheduleSummary(task.schedule, t, i18n.language)}</span>
                  <span>·</span>
                  <span>
                    {task.enabled && task.nextRunAt
                      ? t('agent.schedules.nextRun', {
                          at: formatScheduleTimestamp(task.nextRunAt, i18n.language),
                        })
                      : t('agent.schedules.paused')}
                  </span>
                </p>
                {task.lastMessageId && (
                  <button
                    className="agent-schedule-jump"
                    onClick={() => onJump(task.lastMessageId!)}
                  >
                    {t('agent.schedules.viewLastRun')}
                    {task.lastStatus && ` · ${t(`agent.schedules.status.${task.lastStatus}`)}`}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
