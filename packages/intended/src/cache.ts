import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EventOf } from './events.ts'

export interface FailureRecord {
  end: EventOf<'intent:end'>
  steps: EventOf<'step:end'>[]
  logs: string[]
}

export interface LastRun {
  runId: string
  time: string
  status: 'passed' | 'failed'
  /** IDs whose final status was failed, timeout, crashed or flaky. */
  failed: string[]
  /** The run's `--seed`, so `rerun --failed` replays the same random values. */
  seed?: number
  results: Record<string, FailureRecord>
}

const cacheDir = (root: string) => join(root, '.intended')

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return undefined
  }
}

function writeJson(root: string, name: string, value: unknown) {
  const dir = cacheDir(root)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.gitignore'), '*\n')
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2))
}

export const readLastRun = (root: string) => readJson<LastRun>(join(cacheDir(root), 'last-run.json'))
export const writeLastRun = (root: string, run: LastRun) => writeJson(root, 'last-run.json', run)

export const readDurations = (root: string) => readJson<Record<string, number>>(join(cacheDir(root), 'durations.json')) ?? {}
export const writeDurations = (root: string, durations: Record<string, number>) => writeJson(root, 'durations.json', durations)
