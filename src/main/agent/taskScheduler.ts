import {
  evaluateDueTask,
  type ScheduledRunStatus,
  type ScheduledRunTrigger,
  type ScheduledTask,
} from '../../shared/scheduledTasks'
import type { ScheduledTaskStore } from './storage/scheduledTaskStore'

const DEFAULT_TICK_MS = 30_000

interface QueuedTask {
  taskId: string
  workspaceRoot: string
  trigger: ScheduledRunTrigger
  /** The slot a timed run was queued for; null for a manual run. */
  dueAt: number | null
}

export interface TaskRunOutcome {
  status: Exclude<ScheduledRunStatus, 'running'>
  error: string | null
}

export interface TaskSchedulerOptions {
  store: ScheduledTaskStore
  activeWorkspace(): string | null
  isBusy(): boolean
  canRun(): boolean
  launch(
    task: ScheduledTask,
    trigger: ScheduledRunTrigger,
    onFinish: (outcome: TaskRunOutcome) => void,
  ): Promise<{ conversationId: string; triggerMessageId: string }>
  onTasksChanged(workspaceRoot: string, tasks: ScheduledTask[]): void
  onRunFinished?(
    task: ScheduledTask,
    trigger: ScheduledRunTrigger,
    triggerMessageId: string,
    outcome: TaskRunOutcome,
  ): void
  now?: () => number
  tickMs?: number
}

export class TaskScheduler {
  private readonly queue: QueuedTask[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private launching = false
  private readonly now: () => number
  private readonly tickMs: number

  constructor(private readonly options: TaskSchedulerOptions) {
    this.now = options.now ?? (() => Date.now())
    this.tickMs = options.tickMs ?? DEFAULT_TICK_MS
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.check(), this.tickMs)
    this.check()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.queue.length = 0
  }

  /** Evaluate due tasks for the currently open workspace and drain the queue if idle. */
  check(): void {
    const workspaceRoot = this.options.activeWorkspace()
    if (!workspaceRoot) return
    const currentMs = this.now()
    const tasks = this.options.store.list(workspaceRoot)
    let changed = false
    for (const task of tasks) {
      // A queued task keeps its slot; re-evaluating it could skip a run that is only waiting.
      if (this.queue.some((item) => item.taskId === task.id)) continue
      const decision = evaluateDueTask(task, currentMs)
      if (decision.action === 'wait') continue
      if (decision.action === 'run') {
        this.enqueue({
          taskId: task.id,
          workspaceRoot,
          trigger: decision.trigger,
          dueAt: task.nextRunAt,
        })
        continue
      }
      this.options.store.advanceSchedule(
        task.id,
        decision.nextRunAt,
        decision.disableAfter,
        currentMs,
      )
      changed = true
    }
    if (changed) {
      this.options.onTasksChanged(workspaceRoot, this.options.store.list(workspaceRoot))
    }
    void this.drain()
  }

  /** Queue an immediate manual run for a task in the given workspace. */
  runNow(workspaceRoot: string, taskId: string): ScheduledTask {
    const task = this.options.store.get(taskId)
    if (!task || task.workspaceRoot !== workspaceRoot) {
      throw new Error('Scheduled task not found')
    }
    this.enqueue({ taskId, workspaceRoot, trigger: 'manual', dueAt: null })
    void this.drain()
    return task
  }

  /** Notify the scheduler that AgentService became idle or workspace suspensions cleared. */
  onIdle(): void {
    void this.drain()
  }

  private enqueue(item: QueuedTask): void {
    if (this.queue.some((existing) => existing.taskId === item.taskId)) return
    this.queue.push(item)
  }

  private async drain(): Promise<void> {
    if (this.launching || this.options.isBusy() || !this.options.canRun()) return
    const workspaceRoot = this.options.activeWorkspace()
    if (!workspaceRoot) return
    const index = this.queue.findIndex((item) => item.workspaceRoot === workspaceRoot)
    if (index === -1) return
    const item = this.queue.splice(index, 1)[0]
    const task = this.options.store.get(item.taskId)
    // A timed run that was paused or rescheduled while it waited is no longer owed;
    // check() evaluates the task afresh. Waiting past the grace period alone keeps it.
    const stale = item.trigger !== 'manual' && (!task?.enabled || task.nextRunAt !== item.dueAt)
    if (!task || task.workspaceRoot !== workspaceRoot || stale) {
      void this.drain()
      return
    }
    this.launching = true
    // The queue lives in memory. Advancing the schedule only now keeps a run that was
    // still waiting when Melo quit due, so the next launch applies its missed policy.
    const startedMs = this.now()
    const due = evaluateDueTask(task, startedMs)
    if (due.action !== 'wait') {
      this.options.store.advanceSchedule(task.id, due.nextRunAt, due.disableAfter, startedMs)
    }
    try {
      let runId: string | null = null
      let triggerMessageId = ''
      let deferredOutcome: TaskRunOutcome | null = null
      const finish = (outcome: TaskRunOutcome) => {
        if (!runId) {
          deferredOutcome = outcome
          return
        }
        this.options.store.finishRun(runId, task.id, outcome.status, outcome.error, this.now())
        this.options.onTasksChanged(workspaceRoot, this.options.store.list(workspaceRoot))
        this.options.onRunFinished?.(task, item.trigger, triggerMessageId, outcome)
      }
      const started = await this.options.launch(task, item.trigger, finish)
      triggerMessageId = started.triggerMessageId
      const run = this.options.store.startRun(
        task.id,
        started.conversationId,
        item.trigger,
        started.triggerMessageId,
        this.now(),
      )
      runId = run.id
      this.options.onTasksChanged(workspaceRoot, this.options.store.list(workspaceRoot))
      if (deferredOutcome) finish(deferredOutcome)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Scheduled task failed to start'
      const run = this.options.store.startRun(task.id, '', item.trigger, null, this.now())
      this.options.store.finishRun(run.id, task.id, 'failed', message, this.now())
      this.options.onTasksChanged(workspaceRoot, this.options.store.list(workspaceRoot))
      this.options.onRunFinished?.(task, item.trigger, '', { status: 'failed', error: message })
    } finally {
      this.launching = false
      if (!this.options.isBusy() && this.options.canRun()) void this.drain()
    }
  }
}
