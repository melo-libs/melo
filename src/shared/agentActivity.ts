import { z } from 'zod'

export const agentToolActivitySchema = z.object({
  kind: z.enum([
    'read',
    'edit',
    'delete',
    'move',
    'search',
    'execute',
    'think',
    'fetch',
    'switch_mode',
    'other',
  ]),
  target: z.string().optional(),
  /** What the step acted on when it is not a file: a search query or a command's stated purpose. */
  detail: z.string().optional(),
})

/** melo_list_files on the workspace root has no folder name of its own. */
export const WORKSPACE_ROOT_TARGET = '.'

export type AgentToolActivity = z.infer<typeof agentToolActivitySchema>
