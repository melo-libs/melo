import { lstat, mkdir, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { removeUnownedFiles } from './removeUnownedFiles'
import { agentImageSource } from '../../../shared/agentImages'
import { readAgentImage } from '../../libs/agentImage'

export class ImageArtifacts {
  private readonly directory: string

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

  async size(): Promise<number> {
    let bytes = 0
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name)
        const stat = await lstat(file)
        if (stat.isDirectory()) await walk(file)
        else if (stat.isFile()) bytes += stat.size
      }
    }
    try {
      await this.checkRoot()
      await walk(this.directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return bytes
  }

  async clear(owners = new Set<string>()): Promise<void> {
    await removeUnownedFiles(this.directory, owners)
  }
}
