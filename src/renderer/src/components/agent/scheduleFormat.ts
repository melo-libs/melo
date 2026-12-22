import type { TaskSchedule } from '@shared/scheduledTasks'

const pad2 = (value: number) => String(value).padStart(2, '0')

export function formatTimeOfDay(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`
}

export function formatScheduleSummary(
  schedule: TaskSchedule,
  t: (key: string, options?: Record<string, unknown>) => string,
  language: string,
): string {
  switch (schedule.kind) {
    case 'daily':
      return t('agent.schedules.summaryDaily', {
        time: formatTimeOfDay(schedule.hour, schedule.minute),
      })
    case 'weekly': {
      const days = [...new Set(schedule.weekdays)]
        .sort((a, b) => a - b)
        .map((day) => t(`agent.schedules.weekdayShort.${day}`))
        .join(t('agent.activitySummary.separator'))
      return t('agent.schedules.summaryWeekly', {
        days,
        time: formatTimeOfDay(schedule.hour, schedule.minute),
      })
    }
    case 'interval':
      return schedule.everyMinutes % 60 === 0
        ? t('agent.schedules.summaryHours', { count: schedule.everyMinutes / 60 })
        : t('agent.schedules.summaryMinutes', { count: schedule.everyMinutes })
    case 'once':
      return t('agent.schedules.summaryOnce', {
        at: new Intl.DateTimeFormat(language, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(new Date(schedule.runAt)),
      })
  }
}

export function formatScheduleTimestamp(timestamp: number, language: string): string {
  return new Intl.DateTimeFormat(language, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}
