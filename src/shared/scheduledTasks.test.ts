import { describe, expect, it } from 'vitest'
import {
  computeNextRunAt,
  evaluateDueTask,
  normalizeSchedule,
  SCHEDULE_GRACE_MS,
  scheduledTaskInputSchema,
  type TaskSchedule,
} from './scheduledTasks'

const local = (y: number, m: number, d: number, h: number, min: number, s = 0) =>
  new Date(y, m - 1, d, h, min, s, 0).getTime()

describe('scheduledTasks', () => {
  it('computes daily schedules across same-day, next-day, and month rollover', () => {
    const schedule: TaskSchedule = { kind: 'daily', hour: 21, minute: 30 }
    expect(computeNextRunAt(schedule, local(2026, 12, 22, 10, 0))).toBe(local(2026, 12, 22, 21, 30))
    // Exact boundary advances to the next day so a completed run never retriggers immediately.
    expect(computeNextRunAt(schedule, local(2026, 12, 22, 21, 30))).toBe(
      local(2026, 12, 23, 21, 30),
    )
    expect(computeNextRunAt(schedule, local(2026, 12, 31, 22, 0))).toBe(local(2027, 1, 1, 21, 30))
  })

  it('computes weekly schedules with unsorted or duplicate weekdays', () => {
    // 2026-12-22 is Tuesday (ISO weekday 2).
    const schedule: TaskSchedule = { kind: 'weekly', weekdays: [5, 1, 5], hour: 17, minute: 0 }
    expect(normalizeSchedule(schedule)).toEqual({
      kind: 'weekly',
      weekdays: [1, 5],
      hour: 17,
      minute: 0,
    })
    // From Tuesday 10:00 -> Friday Dec 25 17:00
    expect(computeNextRunAt(schedule, local(2026, 12, 22, 10, 0))).toBe(local(2026, 12, 25, 17, 0))
    // From Friday 18:00 -> Monday Dec 28 17:00
    expect(computeNextRunAt(schedule, local(2026, 12, 25, 18, 0))).toBe(local(2026, 12, 28, 17, 0))
  })

  it('computes interval and one-shot schedules', () => {
    const start = local(2026, 12, 22, 9, 0)
    expect(computeNextRunAt({ kind: 'interval', everyMinutes: 30 }, start)).toBe(
      local(2026, 12, 22, 9, 30),
    )
    const target = local(2026, 12, 25, 14, 0)
    expect(computeNextRunAt({ kind: 'once', runAt: target }, start)).toBe(target)
    expect(computeNextRunAt({ kind: 'once', runAt: target }, target)).toBeNull()
  })

  it('evaluates due, missed-catch-up, missed-skip, and one-shot disable rules', () => {
    const schedule: TaskSchedule = { kind: 'daily', hour: 9, minute: 0 }
    const dueAt = local(2026, 12, 22, 9, 0)

    expect(
      evaluateDueTask(
        { enabled: true, schedule, missedPolicy: 'run_once', nextRunAt: dueAt },
        dueAt - 1000,
      ),
    ).toEqual({ action: 'wait' })

    expect(
      evaluateDueTask(
        { enabled: false, schedule, missedPolicy: 'run_once', nextRunAt: dueAt },
        dueAt + 1000,
      ),
    ).toEqual({ action: 'wait' })

    // Within grace window -> scheduled
    expect(
      evaluateDueTask(
        { enabled: true, schedule, missedPolicy: 'skip', nextRunAt: dueAt },
        dueAt + SCHEDULE_GRACE_MS,
      ),
    ).toEqual({
      action: 'run',
      trigger: 'scheduled',
      nextRunAt: local(2026, 12, 23, 9, 0),
      disableAfter: false,
    })

    // Past grace window with skip -> skip and advance to next future day (even after 7 days away)
    const weekLater = local(2026, 12, 29, 12, 0)
    expect(
      evaluateDueTask(
        { enabled: true, schedule, missedPolicy: 'skip', nextRunAt: dueAt },
        weekLater,
      ),
    ).toEqual({
      action: 'skip',
      nextRunAt: local(2026, 12, 30, 9, 0),
      disableAfter: false,
    })

    // Past grace window with run_once -> single catch-up and advance to next future day
    expect(
      evaluateDueTask(
        { enabled: true, schedule, missedPolicy: 'run_once', nextRunAt: dueAt },
        weekLater,
      ),
    ).toEqual({
      action: 'run',
      trigger: 'catch-up',
      nextRunAt: local(2026, 12, 30, 9, 0),
      disableAfter: false,
    })

    // One-shot disables after running
    expect(
      evaluateDueTask(
        {
          enabled: true,
          schedule: { kind: 'once', runAt: dueAt },
          missedPolicy: 'run_once',
          nextRunAt: dueAt,
        },
        dueAt + 60_000,
      ),
    ).toEqual({
      action: 'run',
      trigger: 'scheduled',
      nextRunAt: null,
      disableAfter: true,
    })
  })

  it('rejects intervals shorter than 15 minutes and blank names', () => {
    expect(
      scheduledTaskInputSchema.safeParse({
        name: 'Too frequent',
        prompt: 'Check inbox',
        schedule: { kind: 'interval', everyMinutes: 5 },
      }).success,
    ).toBe(false)
    expect(
      scheduledTaskInputSchema.safeParse({
        name: '   ',
        prompt: 'Check inbox',
        schedule: { kind: 'daily', hour: 9, minute: 0 },
      }).success,
    ).toBe(false)
  })
})
