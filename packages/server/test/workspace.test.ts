import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..', '..', '..')

function globs(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => /^\s*-\s+(\S+)\s*$/.exec(line)?.[1])
    .filter((glob): glob is string => glob !== undefined && glob.includes('packages'))
}

describe('pnpm workspace', () => {
  it('includes every package folder of the pinned tnega', () => {
    // A tnega pin that adds a package folder breaks `pnpm install` on a clean
    // clone unless this workspace lists it too.
    const ours = new Set(globs(join(root, 'pnpm-workspace.yaml')))
    const missing = globs(join(root, 'tnega', 'pnpm-workspace.yaml'))
      .map((glob) => `tnega/${glob}`)
      .filter((glob) => !ours.has(glob))
    expect(missing).toEqual([])
  })
})
