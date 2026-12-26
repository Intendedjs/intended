import type { Json } from './format.ts'

export const SCHEMA_VERSION = 1

export type Status = 'passed' | 'failed' | 'skipped' | 'todo' | 'blocked' | 'timeout' | 'crashed' | 'flaky'
export type StepKind = 'given' | 'when' | 'then'
export type Keyword = StepKind | 'and' | 'but'
export type Isolation = 'file' | 'intent' | 'serial'

export interface ErrorInfo {
  message: string
  name?: string
  expected?: string
  actual?: string
  diff?: string
  loc?: string
  stack?: string
  ambiguous?: boolean
}

export interface Artifact {
  name: string
  path: string
  contentType?: string
}

export interface StepMeta {
  kind: StepKind
  keyword: Keyword
  title: string
  /** Where the step was written (`file:line:col`), for editors. For a step from a `steps()` group, that is the group's file. */
  loc?: string
  /**
   * Set when the step came from a reusable `steps()` group: its title, where the group was added to this intent (`loc`)
   * and where its `steps()` call is written (`defined`), which is the same for every intent that uses it.
   */
  group?: { title: string; loc?: string; defined?: string }
}

/** Serializable description of one intent, produced by discovery. */
export interface IntentMeta {
  id: string
  title: string
  file: string
  loc: string
  features: string[]
  /** Where each feature in `features` was declared (`file:line:col`), for editors. */
  featureLocs?: string[]
  tags: string[]
  mode: 'run' | 'only' | 'skip' | 'todo'
  concurrent: boolean
  timeout?: number
  /** Per-intent retry budget, overriding config/CLI defaults. */
  retries?: number
  /** Named resource limits acquired for each attempt. */
  uses?: string[]
  steps: StepMeta[]
}

export type RunEvent =
  | {
      v: 1
      type: 'run:start'
      runId: string
      total: number
      workers: number
      seed: number | null
      isolation: Isolation
      time: string
      /** The `--tag` selection (which also picks `projects` settings), when given. */
      tags?: string[]
      /** The `--shard` slice: `index` of `total`, 1-based. */
      shard?: { index: number; total: number }
      /** `--repeat`, when above 1: every attempt is a repeat. Without it, attempts after the first are retries. */
      repeat?: number
      intendedVersion?: string
      nodeVersion?: string
      /** `process.platform-process.arch`, such as `linux-x64`. */
      platform?: string
    }
  | {
      v: 1
      type: 'intent:start'
      id: string
      title: string
      file: string
      worker: number
      attempt: number
      /** Where the intent is declared, `file:line:column`. */
      loc?: string
      /** Enclosing `feature()` titles, outermost first; absent outside any feature. */
      features?: string[]
    }
  | {
      v: 1
      type: 'step:end'
      id: string
      index: number
      kind: StepKind
      keyword: Keyword
      title: string
      status: Status
      durationMs: number
      attempt: number
      /** Where the step is declared, `file:line:column`, when known. */
      loc?: string
      error?: ErrorInfo
    }
  | {
      v: 1
      type: 'intent:end'
      id: string
      title: string
      file: string
      loc: string
      status: Status
      durationMs: number
      attempt: number
      final: boolean
      /** This attempt's own result, on a final event whose `status` sums up several attempts and differs from it. */
      attemptStatus?: Status
      error?: ErrorInfo
      context?: Json
      artifacts: Artifact[]
      /** Named measurements from this attempt. */
      metrics?: Record<string, number>
      rerun?: string
      /** The intent's tags, when it has any. */
      tags?: string[]
    }
  | { v: 1; type: 'log'; stream: 'stdout' | 'stderr'; text: string; worker: number; id?: string }
  | { v: 1; type: 'run:error'; message: string; file?: string; stack?: string }
  | {
      v: 1
      type: 'run:end'
      status: 'passed' | 'failed'
      total: number
      passed: number
      failed: number
      skipped: number
      todo: number
      flaky: number
      durationMs: number
      /** Present when any snapshot was written, updated, found obsolete or removed. */
      snapshots?: { written: number; updated: number; obsolete: number; removed: number }
    }

export type EventOf<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>

/** Event shape before the coordinator stamps the schema version. */
export type Unversioned<E> = E extends RunEvent ? Omit<E, 'v'> : never

export const FAILING: ReadonlySet<Status> = new Set(['failed', 'timeout', 'crashed'])
/** Final results worth reporting in detail, with steps, output and a rerun command. */
export const NOTABLE: ReadonlySet<Status> = new Set([...FAILING, 'flaky'])

/** Feature path and title from an ID, without the internal row hash of `each` intents. */
export const displayTitle = (id: string) => id.split('::').slice(1).join('::').replace(/ \[[0-9a-z]+(#\d+)?\]$/, '')

/** Collects final-attempt steps and logs per intent; shared by the human reporters. */
export class Tracker {
  steps = new Map<string, EventOf<'step:end'>[]>()
  logs = new Map<string, string[]>()
  track(e: RunEvent) {
    if (e.type === 'intent:start') {
      // Each attempt starts clean: reports show the final attempt's steps and output.
      this.steps.set(e.id, [])
      this.logs.set(e.id, [])
    }
    else if (e.type === 'step:end') this.steps.get(e.id)?.push(e)
    else if (e.type === 'log' && e.id) this.logs.get(e.id)?.push(e.text)
  }
}
