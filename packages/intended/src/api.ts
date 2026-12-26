import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { relative, resolve, sep } from 'node:path'
import { readDurations, readLastRun, writeDurations, writeLastRun, type FailureRecord } from './cache.ts'
import { affectedTestFiles, gitChangedFiles } from './changed.ts'
import { findConfig, findFiles, loadConfig, type Config, type Pool, type RunSettings } from './config.ts'
import { completeCoverage, fromRaw, mergeRaw, type Coverage, type RawCoverage } from './coverage.ts'
import { reconcileSnapshots, writeInlineSnapshots, type SnapshotReport, type SnapshotSummary } from './snapshots.ts'
import type { FromWorker } from './worker.ts'
import { FAILING, NOTABLE, SCHEMA_VERSION, type EventOf, type IntentMeta, type Isolation, type RunEvent, type Unversioned } from './events.ts'
import { isPlainObject, rerunCommand } from './execute.ts'
import { spawnWorker, type WorkerHandle } from './pool.ts'
import { seededRandom, shuffle } from './random.ts'

const VERSION = (createRequire(import.meta.url)('../package.json') as { version: string }).version

export interface SelectOptions {
  /** Project root. Default: the current directory. */
  root?: string
  /** Explicit config file path. */
  config?: string
  /** File or directory filters (positional CLI arguments). */
  paths?: string[]
  /** Exact intent IDs, or an ID prefix ending in " > " for a feature. */
  ids?: string[]
  /** Case-insensitive regular expression tested against intent IDs. */
  grep?: string
  tags?: string[]
  excludeTags?: string[]
  /** Only intents that failed in the last run. */
  failed?: boolean
  /** Only test files affected by changes since a git ref (true = HEAD, uncommitted changes). */
  changed?: string | true
  /** "index/total", for example "2/4". */
  shard?: string
  allowOnly?: boolean
  pool?: Pool
  workers?: number
}

export interface RunOptions extends SelectOptions, Partial<Omit<RunSettings, 'pool' | 'workers'>> {
  repeat?: number
  seed?: number
  /** Stop scheduling after this many failures. */
  bail?: number
  passWithNoIntents?: boolean
  /** Collect line coverage of the project's source files (returned in `RunResult.coverage`). */
  coverage?: boolean
  /** Rewrite snapshots that differ, write missing ones, remove obsolete ones. */
  updateSnapshots?: boolean
  /** Debug: one process worker with Node's inspector, intents one at a time, no timeouts. */
  inspect?: 'inspect' | 'inspect-brk'
}

export interface RunResult {
  exitCode: 0 | 1 | 2 | 3
  summary: EventOf<'run:end'>
  /** Present when `coverage` was requested. Workers replaced after a hard timeout lose theirs. */
  coverage?: Coverage
}

const isCI = () => !!process.env.CI && !/^(0|false)$/i.test(process.env.CI)

export class UsageError extends Error {
  override name = 'UsageError'
}

const DEFAULTS: RunSettings = {
  isolation: 'file',
  pool: 'threads',
  workers: Math.max(1, availableParallelism() - 1),
  timeout: 5_000,
  retries: 0,
  maxConcurrency: 5,
  basePort: 40_000,
  resolveExtensions: false,
  transformTypes: false,
  environment: 'node',
}
const DEFAULT_INCLUDE = ['**/*.intent.{ts,mts,js,mjs,tsx,jsx}']
const SKIP_DIRS = new Set(['node_modules', 'dist', '.intended', '.git'])

interface Prepared {
  root: string
  config: Config
  configPath?: string
  settings: RunSettings
  files: string[]
  inspect?: 'inspect' | 'inspect-brk'
}

// ponytail: "no timeout" while debugging is a very long one; 2 × this + 2s still fits setTimeout's 32-bit limit.
const DEBUG_TIMEOUT = 1_000_000_000

async function prepare(opts: SelectOptions & Partial<RunSettings> & { inspect?: 'inspect' | 'inspect-brk'; repeat?: number }): Promise<Prepared> {
  const root = resolve(opts.root ?? process.cwd())
  const configPath = findConfig(root, opts.config)
  // The coordinator imports only the config, before settings are known; test imports and resolve hooks live in workers.
  const config = await loadConfig(configPath)
  const projectSettings = Object.assign({}, ...(opts.tags ?? []).map((t) => config.projects?.[t] ?? {})) as Partial<RunSettings>
  // Only undefined falls through, so an explicit null in config reaches validation instead of being ignored.
  const pick = <K extends keyof RunSettings>(k: K): RunSettings[K] => [opts[k], projectSettings[k], config[k], DEFAULTS[k]].find((value) => value !== undefined) as RunSettings[K]
  const settings: RunSettings = {
    isolation: pick('isolation'),
    pool: pick('pool'),
    workers: pick('workers'),
    timeout: pick('timeout'),
    retries: pick('retries'),
    passRate: pick('passRate'),
    limits: pick('limits'),
    maxConcurrency: pick('maxConcurrency'),
    basePort: pick('basePort'),
    resolveExtensions: pick('resolveExtensions'),
    transformTypes: pick('transformTypes'),
    environment: pick('environment'),
  }
  if (!['node', 'jsdom', 'happy-dom'].includes(settings.environment ?? 'node')) throw new UsageError(`unknown environment "${settings.environment}" (node, jsdom, happy-dom)`)
  if (!['file', 'intent', 'serial'].includes(settings.isolation)) throw new UsageError(`unknown isolation "${settings.isolation}" (file, intent, serial)`)
  if (!['threads', 'processes'].includes(settings.pool)) throw new UsageError(`unknown pool "${settings.pool}" (threads, processes)`)
  if (!(settings.workers >= 1)) throw new UsageError('workers must be at least 1')
  if (opts.repeat !== undefined && (!Number.isSafeInteger(opts.repeat) || opts.repeat < 0)) throw new UsageError('repeat must be a nonnegative safe integer')
  if (settings.passRate !== undefined && (typeof settings.passRate !== 'number' || !(settings.passRate > 0 && settings.passRate <= 1))) throw new UsageError('--pass-rate must be a number greater than 0 and at most 1')
  if (opts.passRate !== undefined && !(opts.repeat! > 1)) throw new UsageError('--pass-rate requires --repeat greater than 1')
  if (settings.limits !== undefined && (!isPlainObject(settings.limits) || Object.entries(settings.limits).some(([name, cap]) => !name.trim() || !Number.isSafeInteger(cap) || cap <= 0))) throw new UsageError('limits must be an object of non-empty names and positive safe integers')
  if (opts.inspect) Object.assign(settings, { pool: 'processes', workers: 1, isolation: 'serial', timeout: DEBUG_TIMEOUT, retries: 0 })
  if (settings.isolation === 'serial') settings.workers = 1

  const files = await findFiles(root, config.include ?? DEFAULT_INCLUDE, config.exclude ?? [], SKIP_DIRS)
  let selected = files
  if (opts.paths?.length) {
    // A path that exists selects that file or everything under that folder; anything else matches as a substring.
    const targets = opts.paths.map((p) => {
      const path = resolve(process.cwd(), p)
      const stat = statSync(path, { throwIfNoEntry: false })
      return { p, path, exists: !!stat, dir: !!stat?.isDirectory() }
    })
    selected = selected.filter((f) => targets.some((t) => (t.exists ? f === t.path || (t.dir && f.startsWith(t.path + sep)) : relative(root, f).includes(t.p))))
  }
  if (opts.changed) selected = affectedTestFiles(selected, gitChangedFiles(root, opts.changed === true ? 'HEAD' : opts.changed))
  return { root, config, ...(configPath ? { configPath } : {}), settings, files: selected, ...(opts.inspect ? { inspect: opts.inspect } : {}) }
}

interface Discovery {
  intents: IntentMeta[]
  sources: Map<string, string>
  errors: Array<{ file: string; message: string; stack?: string }>
}

async function discover(workers: WorkerHandle[], files: string[], fresh?: (index: number) => Promise<WorkerHandle>): Promise<Discovery> {
  const chunks = workers.map((_, i) => files.filter((_, j) => j % workers.length === i))
  const replies = (await Promise.all(workers.map(async (worker, i) => {
    if (!fresh) return [await worker.request({ type: 'discover', files: chunks[i]! }, 'discovered')]
    const replies = []
    for (const file of chunks[i]!) {
      replies.push(await workers[i]!.request({ type: 'discover', files: [file] }, 'discovered'))
      await workers[i]!.shutdown()
      workers[i] = await fresh(i)
    }
    return replies
  }))).flat()
  // Restore global file order so IDs and declaration order are deterministic regardless of worker count.
  const order = new Map(files.map((f, i) => [f, i]))
  const sources = new Map<string, string>()
  for (const r of replies) for (const [id, src] of Object.entries(r.sources)) sources.set(id, src)
  const intents = replies.flatMap((r) => r.intents).sort((a, b) => order.get(sources.get(a.id)!)! - order.get(sources.get(b.id)!)!)
  return { intents, sources, errors: replies.flatMap((r) => r.errors) }
}

function select(all: IntentMeta[], opts: SelectOptions, root: string): IntentMeta[] {
  let out = all
  if (out.some((i) => i.mode === 'only')) {
    if (isCI() && !opts.allowOnly)
      throw new UsageError(`.only found in CI: ${out.filter((i) => i.mode === 'only').map((i) => i.id).join(', ')}. Remove it or pass --allow-only.`)
    out = out.filter((i) => i.mode === 'only')
  }
  if (opts.grep) {
    const re = new RegExp(opts.grep, 'i')
    out = out.filter((i) => re.test(i.id))
  }
  if (opts.tags?.length) out = out.filter((i) => i.tags.some((t) => opts.tags!.includes(t)))
  if (opts.excludeTags?.length) out = out.filter((i) => !i.tags.some((t) => opts.excludeTags!.includes(t)))
  if (opts.ids?.length) out = out.filter((i) => opts.ids!.some((id) => i.id === id || (id.endsWith(' > ') && i.id.startsWith(id))))
  if (opts.failed) {
    const failed = new Set(readLastRun(root)?.failed ?? [])
    out = out.filter((i) => failed.has(i.id))
  }
  if (opts.shard) {
    const { index, total } = parseShard(opts.shard)
    const ids = out.map((i) => i.id).sort()
    const keep = new Set(ids.filter((_, k) => k % total === index - 1))
    out = out.filter((i) => keep.has(i.id))
  }
  return out
}

function parseShard(shard: string): { index: number; total: number } {
  const m = /^(\d+)\/(\d+)$/.exec(shard)
  const index = Number(m?.[1])
  const total = Number(m?.[2])
  if (!m || index < 1 || index > total) throw new UsageError(`--shard must look like 2/4 (got "${shard}")`)
  return { index, total }
}

async function withPool<T>(prep: Prepared, count: number, extra: { runId: string; seed: number; repeat: number; bail: number; coverage?: boolean; updateSnapshots?: boolean; onMessage?: (m: FromWorker) => void }, fn: (workers: WorkerHandle[], spawn: (i: number) => Promise<WorkerHandle>) => Promise<T>): Promise<T> {
  const spawn = (index: number) =>
    spawnWorker(
      prep.settings.pool,
      {
        root: prep.root,
        ...(prep.configPath ? { configPath: prep.configPath } : {}),
        runId: extra.runId,
        seed: extra.seed,
        timeout: prep.settings.timeout,
        retries: prep.settings.retries,
        repeat: extra.repeat,
        ...(extra.repeat > 1 && prep.settings.passRate !== undefined ? { passRate: prep.settings.passRate } : {}),
        ...(prep.settings.limits ? { limits: prep.settings.limits } : {}),
        bail: extra.bail,
        maxConcurrency: prep.settings.isolation === 'serial' ? 1 : prep.settings.maxConcurrency,
        basePort: prep.settings.basePort,
        resolveExtensions: prep.settings.resolveExtensions,
        transformTypes: prep.settings.transformTypes,
        environment: prep.settings.environment,
        ...(extra.coverage ? { coverage: true } : {}),
        ...(extra.updateSnapshots ? { updateSnapshots: true } : {}),
        ...(prep.inspect ? { debug: true } : {}),
        ci: isCI(),
      },
      index,
      // Under VS Code's debugger, child processes are attached through NODE_OPTIONS; a second inspector would clash.
      prep.inspect && !process.env.VSCODE_INSPECTOR_OPTIONS ? [`--${prep.inspect}`] : [],
    ).then((w) => {
      if (extra.onMessage) w.on(extra.onMessage)
      return w
    })
  const workers = await Promise.all(Array.from({ length: Math.max(1, count) }, (_, i) => spawn(i)))
  try {
    return await fn(workers, spawn)
  } finally {
    await Promise.all(workers.map((w) => w.shutdown()))
  }
}

/** Test files the selection options resolve to, without importing them. */
export async function intentFiles(opts: SelectOptions = {}): Promise<string[]> {
  return (await prepare(opts)).files
}

export interface ListResult {
  intents: IntentMeta[]
  errors: Discovery['errors']
}

/** Discovery only: no step runs. */
export async function list(opts: SelectOptions = {}): Promise<ListResult> {
  const prep = await prepare(opts)
  if (!prep.files.length) return { intents: [], errors: [] }
  return withPool(prep, Math.min(prep.settings.workers, prep.files.length), { runId: 'list', seed: 0, repeat: 1, bail: 0 }, async (workers, spawn) => {
    const dom = prep.settings.environment && prep.settings.environment !== 'node'
    const d = await discover(workers, prep.files, dom ? spawn : undefined)
    return { intents: select(d.intents, opts, prep.root), errors: d.errors }
  })
}

interface Batch {
  ids: string[]
  files: string[]
  weight: number
}

function buildBatches(selected: IntentMeta[], sources: Map<string, string>, isolation: Isolation, maxConcurrency: number, durations: Record<string, number>, seed: number | undefined) {
  const random = seed === undefined ? undefined : seededRandom(seed)
  const known = Object.values(durations).sort((a, b) => a - b)
  const median = known[Math.floor(known.length / 2)] ?? 0
  const weight = (ids: string[]) => ids.reduce((sum, id) => sum + (durations[id] ?? median), 0)
  const batch = (items: IntentMeta[]): Batch => {
    const ids = items.map((i) => i.id)
    return { ids, files: [...new Set(ids.map((id) => sources.get(id)!))], weight: weight(ids) }
  }
  const serialTagged = selected.filter((i) => i.tags.includes('serial'))
  const rest = selected.filter((i) => !i.tags.includes('serial'))
  let batches: Batch[]
  if (isolation === 'serial') batches = rest.length ? [batch(random ? shuffle(rest, random) : rest)] : []
  else if (isolation === 'file') {
    const byFile = Map.groupBy(rest, (i) => sources.get(i.id)!)
    batches = [...byFile.values()].map((items) => batch(random ? shuffle(items, random) : items))
  } else {
    batches = []
    const concurrent = rest.filter((i) => i.concurrent)
    for (let k = 0; k < concurrent.length; k += maxConcurrency) batches.push(batch(concurrent.slice(k, k + maxConcurrency)))
    for (const i of rest.filter((i) => !i.concurrent)) batches.push(batch([i]))
  }
  // Seeded runs shuffle; otherwise longest first to cut tail latency.
  batches = random ? shuffle(batches, random) : batches.sort((a, b) => b.weight - a.weight)
  return { batches, serial: serialTagged.map((i) => batch([i])) }
}

/** Runs intents and streams versioned events to `onEvent`. Never throws: errors become `run:error` events. */
export async function run(opts: RunOptions = {}, onEvent: (event: RunEvent) => void = () => {}): Promise<RunResult> {
  const t0 = performance.now()
  const runId = `r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const counts = { total: 0, passed: 0, failed: 0, skipped: 0, todo: 0, flaky: 0 }
  let coverage: Coverage | undefined
  let rawCoverage: RawCoverage | undefined
  let snapshots: SnapshotSummary | undefined
  const snapshotReports: SnapshotReport[] = []
  const passed = new Set<string>()
  const onMessage = (m: FromWorker) => {
    if (m.type === 'coverage') rawCoverage = mergeRaw(rawCoverage ?? {}, m.coverage)
    else if (m.type === 'snapshot') snapshotReports.push(m.report)
  }
  let hadError = false
  const emit = (e: Unversioned<RunEvent>) => {
    const event = { v: SCHEMA_VERSION, ...e } as RunEvent
    if (event.type === 'run:error') hadError = true
    onEvent(event)
  }
  const finish = (exitCode: RunResult['exitCode']): RunResult => {
    const summary: EventOf<'run:end'> = {
      v: SCHEMA_VERSION,
      type: 'run:end',
      status: exitCode === 0 ? 'passed' : 'failed',
      ...counts,
      durationMs: Math.round(performance.now() - t0),
      ...(snapshots ? { snapshots } : {}),
    }
    onEvent(summary)
    return { exitCode, summary, ...(coverage ? { coverage } : {}) }
  }

  let prep: Prepared
  try {
    prep = await prepare(opts)
  } catch (err) {
    emit({ type: 'run:error', message: err instanceof Error ? err.message : String(err) })
    return finish(2)
  }
  if (!prep.files.length) {
    if (!opts.passWithNoIntents) emit({ type: 'run:error', message: `no intent files found under ${prep.root}` })
    return finish(opts.passWithNoIntents ? 0 : 3)
  }

  const repeat = Math.max(1, opts.repeat ?? 1)
  // `rerun --failed` replays the seed of the run that failed, unless a new one is given.
  const chosenSeed = opts.seed ?? (opts.failed ? readLastRun(prep.root)?.seed : undefined)
  const seed = chosenSeed ?? 0
  const durations = readDurations(prep.root)
  const results = new Map<string, FailureRecord>()
  const runTeardowns: Array<() => unknown> = []

  let exitCode: RunResult['exitCode']
  try {
    exitCode = await withPool(prep, Math.min(prep.settings.workers, prep.files.length), { runId, seed, repeat, bail: opts.bail ?? 0, coverage: !!opts.coverage, updateSnapshots: !!opts.updateSnapshots, onMessage }, async (workers, spawn): Promise<RunResult['exitCode']> => {
      const dom = prep.settings.environment && prep.settings.environment !== 'node'
      const d = await discover(workers, prep.files, dom ? spawn : undefined)
      for (const e of d.errors) emit({ type: 'run:error', message: `failed to load ${e.file}: ${e.message}`, file: e.file, ...(e.stack ? { stack: e.stack } : {}) })
      let selected: IntentMeta[]
      try {
        selected = select(d.intents, opts, prep.root)
      } catch (err) {
        emit({ type: 'run:error', message: err instanceof Error ? err.message : String(err) })
        return 2
      }
      const metas = new Map(selected.map((i) => [i.id, i]))
      counts.total = selected.length
      if (!selected.length) {
        if (hadError) return 1
        if (opts.passWithNoIntents) return 0
        emit({ type: 'run:error', message: 'no intents matched the filters' })
        return 3
      }

      // Run-scoped environments: started once here, handles shipped to every worker.
      const runHandles: Record<string, unknown> = {}
      for (const env of prep.config.environments ?? []) {
        if (env.def.scope !== 'run') continue
        try {
          const handle = await env.def.setup({ root: prep.root })
          structuredClone(handle)
          runHandles[env.name] = handle
          if (env.def.teardown) runTeardowns.push(() => env.def.teardown!(handle))
        } catch (err) {
          emit({ type: 'run:error', message: `environment "${env.name}" failed to start: ${err instanceof Error ? err.message : String(err)}` })
          return 1
        }
      }

      const isolation = dom && prep.settings.isolation === 'serial' ? 'file' : prep.settings.isolation
      const concurrency = dom && isolation === 'intent' ? 1 : prep.settings.maxConcurrency
      const { batches, serial } = buildBatches(selected, d.sources, isolation, concurrency, durations, chosenSeed)
      const poolSize = Math.min(prep.settings.workers, Math.max(1, batches.length))
      while (workers.length < poolSize) workers.push(await spawn(workers.length))
      for (const w of workers) w.send({ type: 'handles', runHandles })

      emit({
        type: 'run:start',
        runId,
        total: selected.length,
        workers: workers.length,
        seed: chosenSeed ?? null,
        isolation: prep.settings.isolation,
        time: new Date().toISOString(),
        ...(opts.tags?.length ? { tags: opts.tags } : {}),
        ...(opts.shard ? { shard: parseShard(opts.shard) } : {}),
        ...(repeat > 1 ? { repeat } : {}),
        intendedVersion: VERSION,
        nodeVersion: process.versions.node,
        platform: `${process.platform}-${process.arch}`,
      })

      const steps = new Map<string, EventOf<'step:end'>[]>()
      const logs = new Map<string, string[]>()
      let failures = 0
      let stopping = false
      let drainLimits = () => {}

      const record = (e: RunEvent) => {
        if (e.type === 'intent:start') steps.set(e.id, [])
        else if (e.type === 'step:end') steps.get(e.id)?.push(e)
        else if (e.type === 'log' && e.id) {
          const l = logs.get(e.id) ?? []
          if (l.length < 100) l.push(e.text)
          logs.set(e.id, l)
        } else if (e.type === 'intent:end' && e.final) {
          if (FAILING.has(e.status)) counts.failed++
          else if (e.status in counts) counts[e.status as keyof typeof counts]++
          if (e.status === 'passed') {
            durations[e.id] = e.durationMs
            passed.add(e.id)
          }
          if (NOTABLE.has(e.status)) results.set(e.id, { end: e, steps: steps.get(e.id) ?? [], logs: logs.get(e.id) ?? [] })
          // Only failing and flaky intents keep their steps and output, in the cache.
          steps.delete(e.id)
          logs.delete(e.id)
          if (FAILING.has(e.status) && opts.bail && ++failures >= opts.bail && !stopping) {
            stopping = true
            for (const w of workers) w.send({ type: 'stop' })
            drainLimits()
          }
        }
      }
      const forward = (e: Unversioned<RunEvent>) => {
        // Every final failing or flaky result carries the command that reruns just that intent.
        if (e.type === 'intent:end' && e.final && NOTABLE.has(e.status)) e = { ...e, rerun: rerunCommand(e.id) + (chosenSeed !== undefined ? ` --seed ${chosenSeed}` : '') + (repeat > 1 ? ` --repeat ${repeat}${prep.settings.passRate !== undefined ? ` --pass-rate ${prep.settings.passRate}` : ''}` : '') }
        if (e.type === 'intent:end' && metas.get(e.id)?.tags.length) e = { ...e, tags: metas.get(e.id)!.tags }
        emit(e)
        record({ v: SCHEMA_VERSION, ...e } as RunEvent)
      }

      await new Promise<void>((done, reject) => {
        const queue = [...batches]
        let serialPhase = false
        const inflight = new Map<WorkerHandle, { batch: Batch; started: Set<string>; ended: Set<string>; timers: Map<string, NodeJS.Timeout> }>()
        const waiting: Array<{ worker: WorkerHandle; id: string; uses: string[] }> = []
        const held = new Map<WorkerHandle, Map<string, string[]>>()
        const used = new Map<string, number>()
        // Atomic acquisition, so a waiter never holds a partial set. FIFO per resource: a waiter may pass an earlier
        // blocked one only when they share no resource, so nobody starves and unrelated limits never block each other.
        drainLimits = () => {
          const reserved = new Set<string>()
          for (let i = 0; i < waiting.length; i++) {
            const next = waiting[i]!
            const cancelled = stopping && !inflight.get(next.worker)?.started.has(next.id)
            if (!cancelled && next.uses.some((name) => reserved.has(name) || (used.get(name) ?? 0) >= prep.settings.limits![name]!)) {
              for (const name of next.uses) reserved.add(name)
              continue
            }
            waiting.splice(i--, 1)
            if (!cancelled) {
              const owned = held.get(next.worker) ?? new Map<string, string[]>()
              owned.set(next.id, next.uses)
              held.set(next.worker, owned)
              for (const name of next.uses) used.set(name, (used.get(name) ?? 0) + 1)
            }
            next.worker.send({ type: 'limit:granted', id: next.id, granted: !cancelled })
          }
        }
        const release = (w: WorkerHandle, id: string) => {
          for (const name of held.get(w)?.get(id) ?? []) used.set(name, used.get(name)! - 1)
          held.get(w)?.delete(id)
        }

        const pump = () => {
          if (stopping) queue.length = 0
          if (!queue.length && !inflight.size) {
            if (!serialPhase && serial.length && !stopping) {
              serialPhase = true
              queue.push(...serial)
            } else return done()
          }
          for (const w of workers) {
            if (!queue.length || (serialPhase && inflight.size >= 1)) break
            if (inflight.has(w) || !w.alive) continue
            const batch = queue.shift()!
            inflight.set(w, { batch, started: new Set(), ended: new Set(), timers: new Map() })
            w.send({ type: 'run', ids: batch.ids, files: batch.files })
          }
        }

        const deadline = (id: string) => (prep.inspect ? prep.settings.timeout : (metas.get(id)?.timeout ?? prep.settings.timeout)) * 2 + 2_000

        // The attempt each unfinished intent is on, for the result of one whose worker dies.
        const attempts = new Map<string, number>()
        // Workers we killed: their buffered messages must not produce a second intent:end.
        const dead = new Set<WorkerHandle>()

        const abandon = async (w: WorkerHandle, culprit: string | undefined, status: 'timeout' | 'crashed', message: string) => {
          if (dead.has(w)) return
          dead.add(w)
          const st = inflight.get(w) ?? { batch: { ids: [], files: [], weight: 0 }, started: new Set<string>(), ended: new Set<string>(), timers: new Map() }
          st.timers.forEach(clearTimeout)
          await w.kill()
          for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i]!.worker === w) waiting.splice(i, 1)
          for (const id of held.get(w)?.keys() ?? []) release(w, id)
          held.delete(w)
          drainLimits()
          for (const id of st.started) {
            if (st.ended.has(id)) continue
            const m = metas.get(id)!
            forward({
              type: 'intent:end',
              id,
              title: m.title,
              file: m.file,
              loc: m.loc,
              status: id === culprit ? status : 'crashed',
              durationMs: 0,
              attempt: attempts.get(id) ?? 1,
              final: true,
              artifacts: [],
              error: { message: id === culprit ? message : `${message} (collateral: worker was replaced)` },
            })
          }
          const remaining = st.batch.ids.filter((id) => !st.started.has(id))
          if (remaining.length) queue.unshift({ ...st.batch, ids: remaining })
          const replacement = await spawn(w.index)
          replacement.send({ type: 'handles', runHandles })
          attach(replacement)
          workers[workers.indexOf(w)] = replacement
          inflight.delete(w)
          pump()
        }

        const attach = (w: WorkerHandle) => {
          w.on((msg) => {
            if (dead.has(w)) return
            const st = inflight.get(w)
            if (msg.type === 'limit:acquire' && st) {
              const uses = metas.get(msg.id)?.uses ?? []
              waiting.push({ worker: w, id: msg.id, uses })
              drainLimits()
            } else if (msg.type === 'limit:release') {
              release(w, msg.id)
              drainLimits()
            } else if (msg.type === 'event') {
              const e = msg.event
              if (st && e.type === 'intent:start') {
                st.started.add(e.id)
                attempts.set(e.id, e.attempt)
                clearTimeout(st.timers.get(e.id))
                st.timers.set(e.id, setTimeout(() => void abandon(w, e.id, 'timeout', `hard timeout: intent exceeded ${deadline(e.id)}ms including cleanup; worker terminated`), deadline(e.id)))
              }
              if (st && e.type === 'intent:end') {
                clearTimeout(st.timers.get(e.id))
                if (e.final) st.ended.add(e.id)
                else attempts.set(e.id, e.attempt + 1)
              }
              forward(e)
            } else if (msg.type === 'done' && st) {
              st.timers.forEach(clearTimeout)
              if (dom) {
                // Keep the slot occupied until teardown, including coverage collection, has finished.
                void (async () => {
                  await w.shutdown()
                  const replacement = await spawn(w.index)
                  replacement.send({ type: 'handles', runHandles })
                  attach(replacement)
                  workers[workers.indexOf(w)] = replacement
                  inflight.delete(w)
                  pump()
                })().catch(reject)
              } else {
                inflight.delete(w)
                pump()
              }
            }
          })
          w.onExit((code) => {
            if (!w.expectedExit) void abandon(w, [...(inflight.get(w)?.started ?? [])].find((id) => !inflight.get(w)!.ended.has(id)), 'crashed', `worker exited unexpectedly (code ${code})`)
          })
        }
        workers.forEach(attach)
        pump()
      })

      writeDurations(prep.root, durations)
      writeLastRun(prep.root, {
        runId,
        time: new Date().toISOString(),
        status: counts.failed || hadError ? 'failed' : 'passed',
        failed: [...results.values()].filter((r) => FAILING.has(r.end.status)).map((r) => r.end.id),
        ...(chosenSeed !== undefined ? { seed: chosenSeed } : {}),
        results: Object.fromEntries(results),
      })
      const intentsByFile = Map.groupBy(d.sources.keys(), (id) => d.sources.get(id)!)
      const s = reconcileSnapshots({ testFiles: prep.files, intentsByFile, reports: snapshotReports, passed, update: !!opts.updateSnapshots })
      const inline = writeInlineSnapshots(snapshotReports, prep.root)
      for (const message of inline.errors) emit({ type: 'run:error', message })
      s.written += inline.written
      s.updated += inline.updated
      if (s.written || s.updated || s.obsolete || s.removed) snapshots = s
      return counts.failed || hadError ? 1 : 0
    })
  } catch (err) {
    emit({ type: 'run:error', message: err instanceof Error ? err.message : String(err), ...(err instanceof Error && err.stack ? { stack: err.stack } : {}) })
    exitCode = 1
  } finally {
    for (const fn of runTeardowns.reverse()) {
      try {
        await fn()
      } catch (err) {
        emit({ type: 'run:error', message: `environment teardown failed: ${err instanceof Error ? err.message : String(err)}` })
      }
    }
  }
  if (opts.coverage) coverage = await completeCoverage(fromRaw(rawCoverage ?? {}), prep.root, prep.files, prep.config.coverage)
  return finish(exitCode === 0 && hadError ? 1 : exitCode)
}

export { readLastRun } from './cache.ts'
export { summarize, type Coverage, type CoverageSummary } from './coverage.ts'
export type { LastRun, FailureRecord } from './cache.ts'
export type { RunEvent, IntentMeta } from './events.ts'
