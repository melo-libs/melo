import { lstat, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

// Called under the history maintenance lock, when no turn can create artifacts.
export async function removeUnownedFiles(directory: string, owners: Set<string>): Promise<void> {
  if (!owners.size) {
    await rm(directory, { recursive: true, force: true })
    return
  }
  try {
    const stat = await lstat(directory)
    if (stat.isSymbolicLink()) {
      await rm(directory, { force: true })
      return
    }
    if (!stat.isDirectory()) throw new Error('Invalid history files directory')
    for (const name of await readdir(directory)) {
      if (!owners.has(name)) await rm(path.join(directory, name), { recursive: true, force: true })
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
