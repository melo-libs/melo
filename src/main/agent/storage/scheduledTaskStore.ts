import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import {
  computeNextRunAt,
  normalizeSchedule,
  SCHEDULE_MAX_TASKS_PER_WORKSPACE,
  scheduledTaskInputSchema,
  taskScheduleSchema,
  type MissedPolicy,
  type ScheduledRun,
  type ScheduledRunStatus,
  type ScheduledRunTrigger,
  type ScheduledTask,
  type ScheduledTaskInput,
} from '../../../shared/scheduledTasks'

interface TaskRow {
  id: string
  workspaceRoot: string
  name: string
  prompt: string
  scheduleJson: string
  missedPolicy: MissedPolicy
  enabled: number
  provider: 'claude' | 'codex' | null
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: ScheduledRunStatus | null
  lastMessageId: string | null
  createdAt: number
  updatedAt: number
}

interface RunRow {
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

function hydrateTask(row: TaskRow): ScheduledTask {
  return {
    id: row.id,
    workspaceRoot: row.workspaceRoot,
    name: row.name,
    prompt: row.prompt,
    schedule: taskScheduleSchema.parse(JSON.parse(row.scheduleJson)),
    missedPolicy: row.missedPolicy,
    enabled: row.enabled === 1,
    provider: row.provider,
    nextRunAt: row.nextRunAt,
    lastRunAt: row.lastRunAt,
    lastStatus: row.lastStatus,
    lastMessageId: row.lastMessageId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export class ScheduledTaskStore {
  private readonly db: Database.Database

  constructor(databasePath: string, now = Date.now()) {
    this.db = new Database(databasePath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('busy_timeout = 5000')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        workspaceRoot TEXT NOT NULL,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        scheduleJson TEXT NOT NULL,
        missedPolicy TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        provider TEXT,
        nextRunAt INTEGER,
        lastRunAt INTEGER,
        lastStatus TEXT,
        lastMessageId TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS scheduled_tasks_workspace
        ON scheduled_tasks(workspaceRoot, createdAt);
      CREATE INDEX IF NOT EXISTS scheduled_tasks_due
        ON scheduled_tasks(workspaceRoot, enabled, nextRunAt);
      CREATE TABLE IF NOT EXISTS scheduled_runs (
        id TEXT PRIMARY KEY,
        taskId TEXT NOT NULL,
        conversationId TEXT NOT NULL,
        triggerMessageId TEXT,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        startedAt INTEGER NOT NULL,
        finishedAt INTEGER,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS scheduled_runs_task
        ON scheduled_runs(taskId, startedAt DESC);
    `)
    // Any run marked 'running' across a restart was interrupted when the app exited.
    this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE scheduled_tasks SET lastStatus='stopped', updatedAt=? WHERE lastStatus='running'",
        )
        .run(now)
      this.db
        .prepare("UPDATE scheduled_runs SET status='stopped', finishedAt=? WHERE status='running'")
        .run(now)
    })()
  }

  close(): void {
    this.db.close()
  }

  list(workspaceRoot: string): ScheduledTask[] {
    const rows = this.db
      .prepare('SELECT * FROM scheduled_tasks WHERE workspaceRoot=? ORDER BY createdAt ASC')
      .all(workspaceRoot) as TaskRow[]
    return rows.map(hydrateTask)
  }

  get(id: string): ScheduledTask | null {
    const row = this.db.prepare('SELECT * FROM scheduled_tasks WHERE id=?').get(id) as
      | TaskRow
      | undefined
    return row ? hydrateTask(row) : null
  }

  save(workspaceRoot: string, rawInput: ScheduledTaskInput, now = Date.now()): ScheduledTask {
    const parsed = scheduledTaskInputSchema.parse(rawInput)
    const schedule = normalizeSchedule(parsed.schedule)
    const existing = parsed.id ? this.get(parsed.id) : null
    if (existing && existing.workspaceRoot !== workspaceRoot) {
      throw new Error('Scheduled task belongs to another workspace')
    }
    if (!existing) {
      const count = (
        this.db
          .prepare('SELECT COUNT(*) AS count FROM scheduled_tasks WHERE workspaceRoot=?')
          .get(workspaceRoot) as { count: number }
      ).count
      if (count >= SCHEDULE_MAX_TASKS_PER_WORKSPACE) {
        throw new Error('AGENT_SCHEDULE_LIMIT_REACHED')
      }
    }
    const nextRunAt = parsed.enabled ? computeNextRunAt(schedule, now) : null
    if (parsed.enabled && schedule.kind === 'once' && nextRunAt === null) {
      throw new Error('AGENT_SCHEDULE_ONCE_IN_PAST')
    }
    const id = existing?.id ?? parsed.id ?? randomUUID()
    const createdAt = existing?.createdAt ?? now
    this.db
      .prepare(
        `INSERT INTO scheduled_tasks(
          id, workspaceRoot, name, prompt, scheduleJson, missedPolicy,
          enabled, provider, nextRunAt, lastRunAt, lastStatus, lastMessageId, createdAt, updatedAt
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name=excluded.name,
          prompt=excluded.prompt,
          scheduleJson=excluded.scheduleJson,
          missedPolicy=excluded.missedPolicy,
          enabled=excluded.enabled,
          provider=excluded.provider,
          nextRunAt=excluded.nextRunAt,
          updatedAt=excluded.updatedAt`,
      )
      .run(
        id,
        workspaceRoot,
        parsed.name,
        parsed.prompt,
        JSON.stringify(schedule),
        parsed.missedPolicy,
        parsed.enabled ? 1 : 0,
        parsed.provider ?? null,
        nextRunAt,
        existing?.lastRunAt ?? null,
        existing?.lastStatus ?? null,
        existing?.lastMessageId ?? null,
        createdAt,
        now,
      )
    return this.get(id)!
  }

  setEnabled(id: string, workspaceRoot: string, enabled: boolean, now = Date.now()): ScheduledTask {
    const existing = this.get(id)
    if (!existing || existing.workspaceRoot !== workspaceRoot) {
      throw new Error('Scheduled task not found')
    }
    const nextRunAt = enabled ? computeNextRunAt(existing.schedule, now) : null
    if (enabled && existing.schedule.kind === 'once' && nextRunAt === null) {
      throw new Error('AGENT_SCHEDULE_ONCE_IN_PAST')
    }
    this.db
      .prepare('UPDATE scheduled_tasks SET enabled=?, nextRunAt=?, updatedAt=? WHERE id=?')
      .run(enabled ? 1 : 0, nextRunAt, now, id)
    return this.get(id)!
  }

  delete(id: string, workspaceRoot: string): boolean {
    const existing = this.get(id)
    if (!existing || existing.workspaceRoot !== workspaceRoot) return false
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM scheduled_runs WHERE taskId=?').run(id)
      this.db.prepare('DELETE FROM scheduled_tasks WHERE id=?').run(id)
    })()
    return true
  }

  advanceSchedule(
    id: string,
    nextRunAt: number | null,
    disableAfter = false,
    now = Date.now(),
  ): void {
    if (disableAfter) {
      this.db
        .prepare('UPDATE scheduled_tasks SET enabled=0, nextRunAt=NULL, updatedAt=? WHERE id=?')
        .run(now, id)
    } else {
      this.db
        .prepare('UPDATE scheduled_tasks SET nextRunAt=?, updatedAt=? WHERE id=?')
        .run(nextRunAt, now, id)
    }
  }

  startRun(
    taskId: string,
    conversationId: string,
    trigger: ScheduledRunTrigger,
    triggerMessageId: string | null,
    now = Date.now(),
  ): ScheduledRun {
    const id = randomUUID()
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO scheduled_runs(
            id, taskId, conversationId, triggerMessageId, trigger, status, startedAt, finishedAt, error
          ) VALUES(?, ?, ?, ?, ?, 'running', ?, NULL, NULL)`,
        )
        .run(id, taskId, conversationId, triggerMessageId, trigger, now)
      this.db
        .prepare(
          `UPDATE scheduled_tasks
           SET lastRunAt=?, lastStatus='running', lastMessageId=COALESCE(?, lastMessageId), updatedAt=?
           WHERE id=?`,
        )
        .run(now, triggerMessageId, now, taskId)
    })()
    return {
      id,
      taskId,
      conversationId,
      triggerMessageId,
      trigger,
      status: 'running',
      startedAt: now,
      finishedAt: null,
      error: null,
    }
  }

  finishRun(
    runId: string,
    taskId: string,
    status: Exclude<ScheduledRunStatus, 'running'>,
    error: string | null = null,
    now = Date.now(),
  ): void {
    this.db.transaction(() => {
      this.db
        .prepare('UPDATE scheduled_runs SET status=?, finishedAt=?, error=? WHERE id=?')
        .run(status, now, error, runId)
      this.db
        .prepare('UPDATE scheduled_tasks SET lastStatus=?, updatedAt=? WHERE id=?')
        .run(status, now, taskId)
    })()
  }

  runs(taskId: string, limit = 10): ScheduledRun[] {
    return this.db
      .prepare('SELECT * FROM scheduled_runs WHERE taskId=? ORDER BY startedAt DESC LIMIT ?')
      .all(taskId, limit) as RunRow[]
  }
}
