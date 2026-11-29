import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ImageArtifacts } from './imageArtifacts'

const id = '00000000-0000-4000-8000-000000000001'
let directory: string
let images: ImageArtifacts
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'melo-artifacts-'))
  images = new ImageArtifacts(directory)
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('keeps generated images outside the workspace, survives restart, and clears only conversation images', async () => {
  const workspace = path.join(directory, 'workspace')
  await mkdir(workspace)
  await writeFile(path.join(workspace, 'saved.png'), 'saved')
  await writeFile(path.join(directory, 'conversations.db'), 'history')
  const location = await images.prepare(id)
  await writeFile(path.join(location, '图片.png'), 'image')
  const reopened = new ImageArtifacts(directory)
  expect(await reopened.size()).toBe(5)
  expect(await reopened.read(`melo-image:${id}/%E5%9B%BE%E7%89%87.png`)).toBe(
    'data:image/png;base64,aW1hZ2U=',
  )
  expect(await readdir(workspace)).toEqual(['saved.png'])
  await writeFile(path.join(location, 'a%20b.png'), 'literal')
  await writeFile(path.join(location, 'a b.png'), 'space')
  await writeFile(path.join(location, '100%.png'), 'percent')
  expect(await reopened.read(`melo-image:${id}/a%2520b.png`)).toBe(
    'data:image/png;base64,bGl0ZXJhbA==',
  )
  expect(await reopened.read(`melo-image:${id}/100%25.png`)).toBe(
    'data:image/png;base64,cGVyY2VudA==',
  )
  const [before, , after] = await Promise.all([reopened.size(), reopened.clear(), reopened.size()])
  expect(before).toBe(Buffer.byteLength('imageliteralspacepercent'))
  expect(after).toBe(0)
  await expect(reopened.read(`melo-image:${id}/图片.png`)).rejects.toThrow()
  expect(await readFile(path.join(workspace, 'saved.png'), 'utf8')).toBe('saved')
  expect(await readFile(path.join(directory, 'conversations.db'), 'utf8')).toBe('history')
  expect(await reopened.prepare(id)).toBe(location)
})

it('refuses escaping IDs and symlinked image directories without touching their target', async () => {
  const external = path.join(directory, 'external')
  await mkdir(external)
  await writeFile(path.join(external, 'keep.png'), 'keep')
  await symlink(external, path.join(directory, 'artifacts'))
  await expect(images.prepare(id)).rejects.toThrow('Invalid image directory')
  await expect(images.size()).rejects.toThrow('Invalid image directory')
  await expect(images.prepare('../external')).rejects.toThrow('Invalid conversation')
  await images.clear(new Set([id]))
  expect(await readdir(external)).toEqual(['keep.png'])
  await images.prepare(id)
  await rm(path.join(directory, 'artifacts', id), { recursive: true })
  await symlink(external, path.join(directory, 'artifacts', id))
  await expect(images.read(`melo-image:${id}/keep.png`)).rejects.toThrow('Invalid image directory')
  expect(await images.size()).toBe(0)
})

it('removes only images outside current history on cleanup retry', async () => {
  const other = '00000000-0000-4000-8000-000000000002'
  await writeFile(path.join(await images.prepare(id), 'old.png'), 'old')
  const keep = path.join(await images.prepare(other), 'keep.png')
  await writeFile(keep, 'new')
  await images.clear(new Set([other]))
  expect(await readdir(path.join(directory, 'artifacts'))).toEqual([other])
  expect(await readFile(keep, 'utf8')).toBe('new')
})
