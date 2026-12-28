# Agent scheduled tasks

Melo scheduled tasks run recurring or one-shot Agent prompts inside a workspace
without interrupting interactive conversations. Every run lands in the Agent
timeline with full process traces, reversible file change cards, and optional
macOS notifications.

## Design principles

- **In-app scheduling with sleep and restart catch-up.** Tasks run while Melo is
  open. Missed runs during sleep or app closure are evaluated on launch, workspace
  open, and `powerMonitor` resume according to each task's missed-run policy. Melo
  does not install background OS daemons or LaunchAgents.
- **Single-harness serialization.** Melo owns one Harness process at a time.
  Scheduled triggers never preempt or interrupt an active turn; due tasks wait in
  an in-memory queue and start as soon as `AgentService` becomes idle.
- **Workspace scoping.** Each task belongs to the `workspaceRoot` where it was
  created and only executes while that workspace is open. Returning to a workspace
  immediately checks its tasks for catch-up runs.
- **Isolated execution context.** Each scheduled run starts a session of its own,
  in a second Harness process, containing only Shared Memory and the task prompt.
  The conversation's interactive session is left untouched and keeps its context;
  on the user's next turn it is told the run's final answer, not its steps
  (successful runs only, the latest four).

## Architecture

```mermaid
flowchart LR
    subgraph Main["Main process"]
        DB["SQLite (conversations.db)\nscheduled_tasks + scheduled_runs"]
        SCH["TaskScheduler\n30s tick + startup + powerMonitor resume"]
        SVC["AgentService\nserialized queue + allowChanges + fresh session"]
        CJ["ChangeJournal\nreversible file mutations"]
        MCP["workspaceTools (MCP)\nlist / save / delete tasks"]
        NOTIF["macOS Notification\nclick -> open & jump"]
    end
    subgraph UI["Renderer (Agent panel)"]
        HDR["AgentWindow header\nSchedule button"]
        LIST["AgentSchedules view\nlist / edit / toggle / run now"]
        TL["AgentTranscript\nScheduled badge + Undo cards"]
    end

    SCH <--> DB
    SCH -->|"enqueue when idle"| SVC
    SVC -->|"Melo MCP writes"| CJ
    SVC -->|"on finish / fail"| NOTIF
    MCP <-->|"Approval Card"| DB
    HDR --> LIST
    LIST <-->|"IPC AgentCommand"| SCH
    SVC -->|"AgentView / History"| TL
```

## Data model

Scheduled tasks and run history live in the existing `conversations.db` SQLite
database managed by `ConversationStore`.

### `scheduled_tasks`

| Column                    | Type               | Purpose                                                |
| ------------------------- | ------------------ | ------------------------------------------------------ |
| `id`                      | `TEXT PRIMARY KEY` | Stable UUID                                            |
| `workspaceRoot`           | `TEXT NOT NULL`    | Owning workspace path                                  |
| `name`                    | `TEXT NOT NULL`    | Human-readable task name                               |
| `prompt`                  | `TEXT NOT NULL`    | Prompt sent to the Agent on trigger                    |
| `scheduleJson`            | `TEXT NOT NULL`    | Structured schedule payload (Zod-validated)            |
| `missedPolicy`            | `TEXT NOT NULL`    | `'run_once'` or `'skip'` (default `'run_once'`)        |
| `enabled`                 | `INTEGER NOT NULL` | `1` enabled, `0` paused                                |
| `provider`                | `TEXT`             | Optional provider override; defaults to active setting |
| `nextRunAt`               | `INTEGER`          | Next scheduled epoch timestamp in milliseconds         |
| `lastRunAt`               | `INTEGER`          | Most recent execution start timestamp                  |
| `lastStatus`              | `TEXT`             | `'running'`, `'succeeded'`, `'failed'`, or `'stopped'` |
| `lastMessageId`           | `TEXT`             | Timeline trigger message ID for quick jump             |
| `createdAt` / `updatedAt` | `INTEGER NOT NULL` | Audit timestamps                                       |

### Schedule schema

```ts
type TaskSchedule =
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; weekdays: number[]; hour: number; minute: number }
  | { kind: 'interval'; everyMinutes: number } // minimum 15 minutes
  | { kind: 'once'; runAt: number } // auto-disabled after running
```

`computeNextRunAt(schedule, fromMs)` computes the next occurrence in local wall
time without external cron dependencies, handling month/year rollovers and DST
transitions cleanly.

### `scheduled_runs`

Stores lightweight run logs (`id`, `taskId`, `conversationId`, `triggerMessageId`,
`trigger`, `status`, `startedAt`, `finishedAt`, `error`) so the task list can
display recent outcomes and jump straight to the matching timeline turn.

### Timeline metadata

Trigger messages carry structured metadata in `presentation`:

```ts
scheduled?: {
  taskId: string
  taskName: string
  trigger: 'scheduled' | 'catch-up' | 'manual'
}
```

The transcript renders these turns with a quiet scheduled header (clock glyph,
task name, and trigger source) rather than a user chat bubble, while reusing the
standard process trace, file change cards, Undo controls, and reply layout.

## Permissions and safety boundaries

1. **Melo-managed workspace operations (auto-approved & reversible).**
   During a scheduled turn, `AgentService` scopes `allowChanges = true` strictly
   to that turn (always reset to `false` in `finally`). Managed MCP operations
   (`create-note`, `create-folder`, `edit`, `move`, `trash`, `tags`,
   `smart-folder`) execute automatically with revision checks and full
   `ChangeJournal` undo support. Deletions go to the OS Trash.
2. **Unmanaged native approvals and shared memory.**
   Native shell or out-of-workspace write permissions are outside `ChangeJournal`
   and cannot be undone by Melo. During unattended scheduled runs, any permission
   request that falls outside `allowRun` (including `native` and `memory`) is
   immediately declined with an unattended-mode explanation instead of blocking on
   a 5-minute approval timeout. Read-only native capabilities such as web search,
   web fetch, and attachment parsing continue to work normally.

## Scheduling, catch-up, and concurrency

- **Evaluation triggers:** app startup, workspace activation/switch, a 30-second
  periodic check, and Electron `powerMonitor.on('resume')`.
- **Catch-up with anti-storm protection:** triggers within a 5-minute grace window
  run as `'scheduled'`. Older overdue tasks either advance silently (`'skip'`) or
  enqueue at most one `'catch-up'` run (`'run_once'`) and immediately advance
  `nextRunAt` to the next future slot.
- **Queue serialization:** if `AgentService.running` is `true` or workspace
  suspensions are active, due tasks enqueue deduplicated by `taskId` and drain one
  at a time as soon as the service returns to idle.
  A queued timed run is dropped if the task is paused or rescheduled before it
  starts; one that only waited past the grace window still runs.
- **Failure and stop behavior:** auth, network, or runtime failures record
  `lastStatus = 'failed'` and leave an actionable error card in the timeline
  without tight retry loops. Active scheduled runs can be stopped from the
  composer stop control like any normal turn.

## User experience

- **Agent panel management view:** a schedule button in the `AgentWindow` header
  opens the workspace task list (schedule summary, next run time, last status with
  jump-to-timeline link, enable/disable toggle, Run Now, edit, delete) and a
  create/edit form with starter presets (Inbox organization, periodic digest, web
  research tracking, custom prompt).
- **Conversational MCP management:** `melo_list_scheduled_tasks` (read-only),
  `melo_save_scheduled_task` (create/update via Approval Card), and
  `melo_delete_scheduled_task` (via Approval Card) let users create and adjust
  scheduled tasks directly in chat.
- **Notifications:** when the Agent panel is collapsed or unfocused, completed or
  failed runs raise the existing unread indicator and an optional macOS
  notification that opens Melo directly to the run's timeline entry.

## Implementation phases

1. **Phase 1 — Shared schema, schedule math, and SQLite store:**
   `src/shared/scheduledTasks.ts`, `scheduled_tasks` / `scheduled_runs` tables and
   `ScheduledTaskStore`, unit tests covering schedule math and catch-up rules.
2. **Phase 2 — Main-process scheduler, `AgentService` integration, IPC, and notifications:**
   `TaskScheduler`, turn-scoped `scheduled` runs (`allowChanges`, fresh session,
   unattended non-managed permission fail-fast), IPC commands, `powerMonitor`
   wiring, and macOS notification jump.
3. **Phase 3 — Conversational MCP tools and Approval Cards:**
   `melo_list_scheduled_tasks`, `melo_save_scheduled_task`,
   `melo_delete_scheduled_task`, `agentOperationSchema` extensions, and approval
   rendering.
4. **Phase 4 — Agent panel UI, timeline presentation, and locales:**
   Header entry, `AgentSchedules` view and editor with presets, timeline scheduled
   trigger header, English & Simplified Chinese locales, full verification.
