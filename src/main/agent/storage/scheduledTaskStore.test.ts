import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ScheduledTaskStore } from './scheduledTaskStore'

const dirs: string[] = []

function createStore(now = new Date(2026, 11, 22, 10, 0, 0).getTime()) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'melo-scheduled-store-'))
  dirs.push(dir)
  const dbPath = path.join(dir, 'conversations.db')
  return { dbPath, store: new ScheduledTaskStore(dbPath, now) }
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('ScheduledTaskStore', () => {
  it('creates, updates, toggles, lists by workspace, and deletes tasks', () => {
    const now = new Date(2026, 11, 22, 10, 0, 0).getTime()
    const { store } = createStore(now)
    try {
      const created = store.save(
        '/notes/a',
        {
          name: 'Daily Inbox Cleanup',
          prompt: 'Organize Inbox notes',
          schedule: { kind: 'daily', hour: 21, minute: 0 },
          missedPolicy: 'run_once',
          enabled: true,
        },
        now,
      )
      expect(created.workspaceRoot).toBe('/notes/a')
      expect(created.nextRunAt).toBe(new Date(2026, 11, 22, 21, 0, 0).getTime())
      expect(store.list('/notes/b')).toEqual([])
      expect(store.list('/notes/a')).toHaveLength(1)

      // Update preserves createdAt and recalculates nextRunAt.
      const updated = store.save(
        '/notes/a',
        {
          id: created.id,
          name: 'Evening Cleanup',
          prompt: 'Organize and tag Inbox',
          schedule: { kind: 'daily', hour: 22, minute: 15 },
          missedPolicy: 'skip',
          enabled: true,
        },
        now + 1000,
      )
      expect(updated.id).toBe(created.id)
      expect(updated.createdAt).toBe(created.createdAt)
      expect(updated.name).toBe('Evening Cleanup')
      expect(updated.nextRunAt).toBe(new Date(2026, 11, 22, 22, 15, 0).getTime())

      // Cross-workspace modification is rejected.
      expect(() =>
        store.save(
          '/notes/b',
          {
            id: created.id,
            name: 'Hijack',
            prompt: 'Nope',
            schedule: { kind: 'daily', hour: 9, minute: 0 },
            missedPolicy: 'skip',
            enabled: true,
          },
          now + 2000,
        ),
      ).toThrow('another workspace')

      // Toggle off clears nextRunAt; toggle on computes nextRunAt.
      const paused = store.setEnabled(created.id, '/notes/a', false, now + 3000)
      expect(paused.enabled).toBe(false)
      expect(paused.nextRunAt).toBeNull()

      const resumed = store.setEnabled(created.id, '/notes/a', true, now + 4000)
      expect(resumed.enabled).toBe(true)
      expect(resumed.nextRunAt).toBe(new Date(2026, 11, 22, 22, 15, 0).getTime())

      expect(store.delete(created.id, '/notes/b')).toBe(false)
      expect(store.delete(created.id, '/notes/a')).toBe(true)
      expect(store.list('/notes/a')).toEqual([])
    } finally {
      store.close()
    }
  })

  it('tracks run lifecycle and recovers stale running tasks on restart', () => {
    const now = new Date(2026, 11, 22, 10, 0, 0).getTime()
    const { dbPath, store } = createStore(now)
    let reopened: ScheduledTaskStore | undefined
    try {
      const task = store.save(
        '/notes/a',
        {
          name: 'Weekly Digest',
          prompt: 'Summarize notes',
          schedule: { kind: 'weekly', weekdays: [5], hour: 17, minute: 0 },
          missedPolicy: 'run_once',
          enabled: true,
        },
        now,
      )
      const run = store.startRun(task.id, 'conv-1', 'scheduled', 'msg-1', now + 1000)
      expect(store.get(task.id)?.lastStatus).toBe('running')
      expect(store.get(task.id)?.lastMessageId).toBe('msg-1')

      store.finishRun(run.id, task.id, 'succeeded', null, now + 5000)
      expect(store.get(task.id)?.lastStatus).toBe('succeeded')
      expect(store.runs(task.id)).toHaveLength(1)
      expect(store.runs(task.id)[0].status).toBe('succeeded')

      // Simulate an app crash while another run is in flight.
      store.startRun(task.id, 'conv-1', 'manual', 'msg-2', now + 6000)
      store.close()

      reopened = new ScheduledTaskStore(dbPath, now + 9000)
      expect(reopened.get(task.id)?.lastStatus).toBe('stopped')
      expect(reopened.runs(task.id)[0].status).toBe('stopped')
      expect(reopened.runs(task.id)[0].finishedAt).toBe(now + 9000)

      // Enabling a one-time task whose target time has passed is rejected cleanly.
      const once = reopened.save(
        '/notes/a',
        {
          name: 'One-shot',
          prompt: 'Run once',
          schedule: { kind: 'once', runAt: now + 20_000 },
          missedPolicy: 'run_once',
          enabled: true,
        },
        now + 10_000,
      )
      reopened.advanceSchedule(once.id, null, true, now + 25_000)
      expect(() => reopened!.setEnabled(once.id, '/notes/a', true, now + 30_000)).toThrow(
        'AGENT_SCHEDULE_ONCE_IN_PAST',
      )
    } finally {
      reopened?.close()
    }
  })
})
