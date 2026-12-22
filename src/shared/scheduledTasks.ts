import { z } from 'zod'

export const SCHEDULE_MIN_INTERVAL_MINUTES = 15
export const SCHEDULE_MAX_INTERVAL_MINUTES = 7 * 24 * 60
export const SCHEDULE_GRACE_MS = 5 * 60 * 1000
export const SCHEDULE_MAX_TASKS_PER_WORKSPACE = 50

const hourSchema = z.number().int().min(0).max(23)
const minuteSchema = z.number().int().min(0).max(59)
const weekdaySchema = z.number().int().min(1).max(7)

export const taskScheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('daily'),
    hour: hourSchema,
    minute: minuteSchema,
  }),
  z.object({
    kind: z.literal('weekly'),
    weekdays: z.array(weekdaySchema).min(1).max(7),
    hour: hourSchema,
    minute: minuteSchema,
  }),
  z.object({
    kind: z.literal('interval'),
    everyMinutes: z
      .number()
      .int()
      .min(SCHEDULE_MIN_INTERVAL_MINUTES)
      .max(SCHEDULE_MAX_INTERVAL_MINUTES),
  }),
  z.object({
    kind: z.literal('once'),
    runAt: z.number().int().positive(),
  }),
])

export type TaskSchedule = z.infer<typeof taskScheduleSchema>

export const missedPolicySchema = z.enum(['run_once', 'skip'])
export type MissedPolicy = z.infer<typeof missedPolicySchema>

export const scheduledRunTriggerSchema = z.enum(['scheduled', 'catch-up', 'manual'])
export type ScheduledRunTrigger = z.infer<typeof scheduledRunTriggerSchema>

export const scheduledRunStatusSchema = z.enum(['running', 'succeeded', 'failed', 'stopped'])
export type ScheduledRunStatus = z.infer<typeof scheduledRunStatusSchema>

export const scheduledTaskInputSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(16000),
  schedule: taskScheduleSchema,
  missedPolicy: missedPolicySchema.default('run_once'),
  enabled: z.boolean().default(true),
  provider: z.enum(['claude', 'codex']).nullable().optional(),
})
export type ScheduledTaskInput = z.infer<typeof scheduledTaskInputSchema>

export const scheduledMessageMetaSchema = z.object({
  taskId: z.string().uuid(),
  taskName: z.string().min(1).max(120),
  trigger: scheduledRunTriggerSchema,
})
export type ScheduledMessageMeta = z.infer<typeof scheduledMessageMetaSchema>

export interface ScheduledTask {
  id: string
  workspaceRoot: string
  name: string
  prompt: string
  schedule: TaskSchedule
  missedPolicy: MissedPolicy
  enabled: boolean
  provider: 'claude' | 'codex' | null
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: ScheduledRunStatus | null
  lastMessageId: string | null
  createdAt: number
  updatedAt: number
}

export interface ScheduledRun {
  id: string
  taskId: string
  conversationId: string
  triggerMessageId: string | null
  trigger: ScheduledRunTrigger
  status: ScheduledRunStatus
  startedAt: number
  finishedAt: number | null
  error: string | null
}

/** ISO weekday: Monday = 1 .. Sunday = 7 in local wall time. */
export function isoWeekday(date: Date): number {
  const day = date.getDay()
  return day === 0 ? 7 : day
}

/** Deduplicate and sort weekly days so stored schedules stay canonical. */
export function normalizeSchedule(schedule: TaskSchedule): TaskSchedule {
  if (schedule.kind !== 'weekly') return schedule
  return {
    ...schedule,
    weekdays: [...new Set(schedule.weekdays)].sort((a, b) => a - b),
  }
}

/** Compute the next run timestamp strictly after `fromMs` in local wall time. */
export function computeNextRunAt(schedule: TaskSchedule, fromMs: number): number | null {
  switch (schedule.kind) {
    case 'once':
      return schedule.runAt > fromMs ? schedule.runAt : null
    case 'interval':
      return fromMs + schedule.everyMinutes * 60_000
    case 'daily': {
      const base = new Date(fromMs)
      const y = base.getFullYear()
      const m = base.getMonth()
      const d = base.getDate()
      const today = new Date(y, m, d, schedule.hour, schedule.minute, 0, 0)
      if (today.getTime() > fromMs) return today.getTime()
      return new Date(y, m, d + 1, schedule.hour, schedule.minute, 0, 0).getTime()
    }
    case 'weekly': {
      const normalized = normalizeSchedule(schedule)
      if (normalized.kind !== 'weekly' || normalized.weekdays.length === 0) return null
      const base = new Date(fromMs)
      const y = base.getFullYear()
      const m = base.getMonth()
      const d = base.getDate()
      for (let offset = 0; offset <= 7; offset++) {
        const candidate = new Date(y, m, d + offset, normalized.hour, normalized.minute, 0, 0)
        if (normalized.weekdays.includes(isoWeekday(candidate)) && candidate.getTime() > fromMs) {
          return candidate.getTime()
        }
      }
      return null
    }
  }
}

export type DueTaskDecision =
  | { action: 'wait' }
  | {
      action: 'run'
      trigger: 'scheduled' | 'catch-up'
      nextRunAt: number | null
      disableAfter: boolean
    }
  | {
      action: 'skip'
      nextRunAt: number | null
      disableAfter: boolean
    }

/**
 * Decide whether an enabled task is due at `nowMs`.
 * Overdue runs past `SCHEDULE_GRACE_MS` either skip or catch up at most once,
 * always advancing `nextRunAt` to the next future slot to prevent catch-up storms.
 */
export function evaluateDueTask(
  task: Pick<ScheduledTask, 'enabled' | 'schedule' | 'missedPolicy' | 'nextRunAt'>,
  nowMs: number,
  graceMs = SCHEDULE_GRACE_MS,
): DueTaskDecision {
  if (!task.enabled || task.nextRunAt === null || nowMs < task.nextRunAt) {
    return { action: 'wait' }
  }
  const overdueMs = nowMs - task.nextRunAt
  const nextRunAt = computeNextRunAt(task.schedule, nowMs)
  const disableAfter = task.schedule.kind === 'once'
  if (overdueMs <= graceMs) {
    return { action: 'run', trigger: 'scheduled', nextRunAt, disableAfter }
  }
  if (task.missedPolicy === 'skip') {
    return { action: 'skip', nextRunAt, disableAfter }
  }
  return { action: 'run', trigger: 'catch-up', nextRunAt, disableAfter }
}
