import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScheduledTaskStore } from './storage/scheduledTaskStore'
import { TaskScheduler, type TaskRunOutcome } from './taskScheduler'

const dirs: string[] = []

function createFixture(initialNow: number) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'melo-scheduler-'))
  dirs.push(dir)
  const store = new ScheduledTaskStore(path.join(dir, 'conversations.db'), initialNow)
  return { store }
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('TaskScheduler', () => {
  it('queues due tasks while busy and runs them sequentially once idle', async () => {
    let clock = new Date(2026, 11, 22, 8, 55, 0).getTime()
    const { store } = createFixture(clock)
    try {
      const task1 = store.save(
        '/notes',
        {
          name: 'Morning Brief',
          prompt: 'Summarize today',
          schedule: { kind: 'daily', hour: 9, minute: 0 },
          missedPolicy: 'run_once',
          enabled: true,
        },
        clock,
      )
      const task2 = store.save(
        '/notes',
        {
          name: 'Inbox Check',
          prompt: 'Organize inbox',
          schedule: { kind: 'daily', hour: 9, minute: 0 },
          missedPolicy: 'run_once',
          enabled: true,
        },
        clock,
      )

      let busy = true
      const launched: {
        name: string
        trigger: string
        finish: (outcome: TaskRunOutcome) => void
      }[] = []
      const finished = vi.fn()
      const scheduler = new TaskScheduler({
        store,
        activeWorkspace: () => '/notes',
        isBusy: () => busy,
        canRun: () => true,
        launch: async (task, trigger, onFinish) => {
          busy = true
          launched.push({ name: task.name, trigger, finish: onFinish })
          return { conversationId: 'conv-1', triggerMessageId: `msg-${launched.length}` }
        },
        onTasksChanged: () => {},
        onRunFinished: finished,
        now: () => clock,
      })

      // Advance to 09:01 while user is busy chatting: both tasks are due and queued, neither starts yet.
      clock = new Date(2026, 11, 22, 9, 1, 0).getTime()
      scheduler.check()
      expect(launched).toHaveLength(0)
      // Repeated ticks must not duplicate queued tasks.
      scheduler.check()

      // User finishes chatting -> first task launches.
      busy = false
      scheduler.onIdle()
      await vi.waitFor(() => expect(launched).toHaveLength(1))
      expect(launched[0].name).toBe(task1.name)
      expect(launched[0].trigger).toBe('scheduled')
      expect(store.get(task1.id)?.lastStatus).toBe('running')

      // Finish first task -> idle triggers second task.
      busy = false
      launched[0].finish({ status: 'succeeded', error: null })
      scheduler.onIdle()
      await vi.waitFor(() => expect(launched).toHaveLength(2))
      expect(launched[1].name).toBe(task2.name)
      expect(store.get(task1.id)?.lastStatus).toBe('succeeded')

      busy = false
      launched[1].finish({ status: 'succeeded', error: null })
      expect(store.get(task2.id)?.lastStatus).toBe('succeeded')
      expect(finished).toHaveBeenCalledTimes(2)
      // Both tasks advanced to tomorrow 09:00.
      const tomorrow = new Date(2026, 11, 23, 9, 0, 0).getTime()
      expect(store.get(task1.id)?.nextRunAt).toBe(tomorrow)
      expect(store.get(task2.id)?.nextRunAt).toBe(tomorrow)
    } finally {
      store.close()
    }
  })

  it('respects missedPolicy skip vs run_once and workspace scoping', async () => {
    let clock = new Date(2026, 11, 22, 8, 0, 0).getTime()
    const { store } = createFixture(clock)
    try {
      const catchUpTask = store.save(
        '/notes/a',
        {
          name: 'Catch Up',
          prompt: 'Run missed once',
          schedule: { kind: 'daily', hour: 9, minute: 0 },
          missedPolicy: 'run_once',
          enabled: true,
        },
        clock,
      )
      const skipTask = store.save(
        '/notes/a',
        {
          name: 'Skip Missed',
          prompt: 'Skip if missed',
          schedule: { kind: 'daily', hour: 9, minute: 0 },
          missedPolicy: 'skip',
          enabled: true,
        },
        clock,
      )

      let workspace = '/notes/b'
      const launched: string[] = []
      const scheduler = new TaskScheduler({
        store,
        activeWorkspace: () => workspace,
        isBusy: () => false,
        canRun: () => true,
        launch: async (task, trigger, onFinish) => {
          launched.push(`${task.name}:${trigger}`)
          onFinish({ status: 'succeeded', error: null })
          return { conversationId: 'c1', triggerMessageId: 'm1' }
        },
        onTasksChanged: () => {},
        now: () => clock,
      })

      // Two days later while workspace B is open: workspace A tasks do not run.
      clock = new Date(2026, 11, 24, 15, 0, 0).getTime()
      scheduler.check()
      expect(launched).toEqual([])

      // Switch back to workspace A -> catch-up runs once, skip advances silently.
      workspace = '/notes/a'
      scheduler.check()
      await vi.waitFor(() => expect(launched).toEqual(['Catch Up:catch-up']))
      expect(store.get(catchUpTask.id)?.lastStatus).toBe('succeeded')
      expect(store.get(skipTask.id)?.lastStatus).toBeNull()
      const nextMorning = new Date(2026, 11, 25, 9, 0, 0).getTime()
      expect(store.get(catchUpTask.id)?.nextRunAt).toBe(nextMorning)
      expect(store.get(skipTask.id)?.nextRunAt).toBe(nextMorning)
    } finally {
      store.close()
    }
  })

  it('drops a queued run that was paused or rescheduled while it waited', async () => {
    let clock = new Date(2026, 11, 22, 8, 55, 0).getTime()
    const { store } = createFixture(clock)
    try {
      const input = (name: string) => ({
        name,
        prompt: 'Summarize today',
        schedule: { kind: 'daily' as const, hour: 9, minute: 0 },
        missedPolicy: 'skip' as const,
        enabled: true,
      })
      const paused = store.save('/notes', input('Paused'), clock)
      const moved = store.save('/notes', input('Moved'), clock)
      const waiting = store.save('/notes', input('Waiting'), clock)
      let busy = true
      const launched: string[] = []
      const scheduler = new TaskScheduler({
        store,
        activeWorkspace: () => '/notes',
        isBusy: () => busy,
        canRun: () => true,
        launch: async (task, trigger, onFinish) => {
          launched.push(`${task.name}:${trigger}`)
          onFinish({ status: 'succeeded', error: null })
          return { conversationId: 'c1', triggerMessageId: 'm1' }
        },
        onTasksChanged: () => {},
        now: () => clock,
      })

      // 09:00: all three are due and wait behind a busy Agent.
      clock = new Date(2026, 11, 22, 9, 0, 0).getTime()
      scheduler.check()
      store.setEnabled(paused.id, '/notes', false, clock)
      store.save(
        '/notes',
        { ...input('Moved'), id: moved.id, schedule: { kind: 'daily', hour: 18, minute: 0 } },
        clock,
      )

      // 09:20: the Agent is free. Only the untouched task runs, late but not skipped.
      clock = new Date(2026, 11, 22, 9, 20, 0).getTime()
      busy = false
      scheduler.onIdle()
      await vi.waitFor(() => expect(launched).toEqual(['Waiting:scheduled']))
      scheduler.check()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(launched).toEqual(['Waiting:scheduled'])
      expect(store.get(paused.id)?.enabled).toBe(false)
      expect(store.get(moved.id)?.nextRunAt).toBe(new Date(2026, 11, 22, 18, 0, 0).getTime())
      expect(store.get(waiting.id)?.nextRunAt).toBe(new Date(2026, 11, 23, 9, 0, 0).getTime())
    } finally {
      store.close()
    }
  })

  it('keeps a run that was still queued when Melo quit', async () => {
    let clock = new Date(2026, 11, 22, 8, 55, 0).getTime()
    const { store } = createFixture(clock)
    try {
      const daily = store.save(
        '/notes',
        {
          name: 'Daily',
          prompt: 'Summarize today',
          schedule: { kind: 'daily', hour: 9, minute: 0 },
          missedPolicy: 'run_once',
          enabled: true,
        },
        clock,
      )
      const once = store.save(
        '/notes',
        {
          name: 'Once',
          prompt: 'Run a single time',
          schedule: { kind: 'once', runAt: new Date(2026, 11, 22, 9, 0, 0).getTime() },
          missedPolicy: 'run_once',
          enabled: true,
        },
        clock,
      )
      const launched: string[] = []
      const create = (isBusy: () => boolean) =>
        new TaskScheduler({
          store,
          activeWorkspace: () => '/notes',
          isBusy,
          canRun: () => true,
          launch: async (task, trigger, onFinish) => {
            launched.push(`${task.name}:${trigger}`)
            onFinish({ status: 'succeeded', error: null })
            return { conversationId: 'c1', triggerMessageId: 'm1' }
          },
          onTasksChanged: () => {},
          now: () => clock,
        })

      // 09:00: both are due, but the Agent is answering, so they only wait in the queue.
      clock = new Date(2026, 11, 22, 9, 0, 0).getTime()
      const beforeQuit = create(() => true)
      beforeQuit.check()
      beforeQuit.stop()
      expect(launched).toEqual([])
      expect(store.get(daily.id)?.nextRunAt).toBe(clock)
      expect(store.get(once.id)?.enabled).toBe(true)

      // 09:30: Melo is opened again and both missed runs are caught up once.
      clock = new Date(2026, 11, 22, 9, 30, 0).getTime()
      create(() => false).check()
      await vi.waitFor(() => expect(launched).toEqual(['Daily:catch-up', 'Once:catch-up']))
      expect(store.get(daily.id)?.nextRunAt).toBe(new Date(2026, 11, 23, 9, 0, 0).getTime())
      expect(store.get(once.id)?.enabled).toBe(false)
    } finally {
      store.close()
    }
  })
})
