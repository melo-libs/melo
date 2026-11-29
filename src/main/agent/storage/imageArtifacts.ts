import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { removeUnownedFiles } from './removeUnownedFiles'
import { agentImageSource } from '../../../shared/agentImages'
import { readAgentImage } from '../../libs/agentImage'

export class ImageArtifacts {
  private readonly directory: string
  private maintenance: Promise<void> = Promise.resolve()

  constructor(directory: string) {
    this.directory = path.join(directory, 'artifacts')
  }

  async prepare(conversationId: string): Promise<string> {
    this.source(conversationId)
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await this.checkRoot()
    await mkdir(path.join(this.directory, conversationId), { recursive: true, mode: 0o700 })
    return this.resolve(conversationId)
  }

  async read(source: string): Promise<string> {
    const image = agentImageSource(source)
    if (image?.kind !== 'conversation') throw new Error('Invalid conversation image')
    return readAgentImage(await this.resolve(image.conversationId), encodeURIComponent(image.name))
  }

  private source(conversationId: string) {
    if (agentImageSource(`melo-image:${conversationId}/image.png`)?.kind !== 'conversation')
      throw new Error('Invalid conversation ID')
  }

  private async resolve(conversationId: string): Promise<string> {
    await this.checkRoot()
    const parent = await realpath(path.dirname(this.directory))
    const expected = path.join(parent, 'artifacts', conversationId)
    if ((await realpath(expected)) !== expected) throw new Error('Invalid image directory')
    return expected
  }

  private async checkRoot(): Promise<void> {
    const parent = await realpath(path.dirname(this.directory))
    if ((await realpath(this.directory)) !== path.join(parent, 'artifacts'))
      throw new Error('Invalid image directory')
  }

  // Size reads and deletions share a queue so Settings never observes a half-cleared directory.
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.maintenance.then(operation)
    this.maintenance = result.then(
      () => {},
      () => {},
    )
    return result
  }

  size(): Promise<number> {
    return this.enqueue(() => this.measure())
  }

  private async measure(): Promise<number> {
    const walk = async (directory: string): Promise<number> => {
      let bytes = 0
      const entries = await readdir(directory, { withFileTypes: true })
      for (const entry of entries) {
        const file = path.join(directory, entry.name)
        try {
          const stat = await lstat(file)
          if (stat.isDirectory()) bytes += await walk(file)
          else if (stat.isFile()) bytes += stat.size
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
      return bytes
    }
    try {
      await this.checkRoot()
      return await walk(this.directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return 0
    }
  }

  clear(owners = new Set<string>()): Promise<void> {
    return this.enqueue(() => removeUnownedFiles(this.directory, owners))
  }
}
