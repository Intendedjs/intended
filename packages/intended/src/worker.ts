import { AsyncLocalStorage } from 'node:async_hooks'
import { createRequire } from 'node:module'
import { isMainThread, parentPort } from 'node:worker_threads'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadConfig } from './config.ts'
import { startCoverage, takeCoverage, type RawCoverage } from './coverage.ts'
import { SnapshotMatcher, type SnapshotReport } from './snapshots.ts'
import { SKIP, registry, toMeta, type IntentDef } from './dsl.ts'
import { runtime, teardownWorkerEnvironments } from './env.ts'
import { FAILING, type IntentMeta, type RunEvent, type Status, type Unversioned } from './events.ts'
import { executeIntent, toErrorInfo, type Running } from './execute.ts'
import type { Redact } from './format.ts'
import { posixRelative } from './stack.ts'
import { isCommonJsEntry, registerAliases, registerModuleDetection, registerExtensionResolution, registerTypeImportElision } from './resolve.ts'
import { startDom } from './dom.ts'
import { registerJsx } from './jsx.ts'
import { registerModuleMocks } from './mock-import.ts'

export interface InitMessage {
  type: 'init'
  index: number
  port: number
  root: string
  configPath?: string
  runId: string
  seed: number
  timeout: number
  retries: number
  repeat: number
  passRate?: number
  limits?: Record<string, number>
  maxConcurrency: number
  resolveExtensions?: boolean
  transformTypes?: boolean
  environment?: 'node' | 'jsdom' | 'happy-dom'
  /** 0 = off. Each worker also enforces it locally, so a single worker bails deterministically. */
  bail: number
  /** Collect V8 line coverage and send it before `bye`. */
  coverage?: boolean
  updateSnapshots?: boolean
  /** `--inspect`: ignore intent and step timeouts. */
  debug?: boolean
  /** In CI a missing snapshot fails instead of being written. */
  ci?: boolean
}
export type ToWorker =
  | InitMessage
  | { type: 'discover'; files: string[] }
  | { type: 'handles'; runHandles: Record<string, unknown> }
  | { type: 'run'; ids: string[]; files: string[] }
  | { type: 'limit:granted'; id: string; granted: boolean }
  /** Bail: finish the running intent, start no more. */
  | { type: 'stop' }
  | { type: 'shutdown' }
export type FromWorker =
  | { type: 'ready' }
  | {
      type: 'discovered'
      intents: IntentMeta[]
      /** Intent ID → absolute path of the test file whose import declared it. */
      sources: Record<string, string>
      errors: Array<{ file: string; message: string; stack?: string }>
    }
  | { type: 'event'; event: Unversioned<RunEvent> }
  | { type: 'done' }
  | { type: 'limit:acquire'; id: string }
  | { type: 'limit:release'; id: string }
  | { type: 'coverage'; coverage: RawCoverage }
  | { type: 'snapshot'; report: SnapshotReport }
  | { type: 'bye' }

const send = (msg: FromWorker) => (isMainThread ? process.send!(msg) : parentPort!.postMessage(msg))
const onMessage = (fn: (msg: ToWorker) => void) => (isMainThread ? process.on('message', fn) : parentPort!.on('message', fn))

let closeDom: Promise<() => Promise<void>> | undefined
let init: InitMessage
let redact: Redact | undefined
const running = new Set<Running>()
let stopped = false
let failures = 0
const runningIds = new Set<string>()
const acquiring = new Map<string, (granted: boolean) => void>()
/** Which intent the current async context belongs to, so output is attributed even when intents run concurrently. */
const currentIntent = new AsyncLocalStorage<string>()

let snapshots: SnapshotMatcher
const runningDef = (matcher: string) => {
  const def = registry.intents.get(currentIntent.getStore() ?? '')
  if (!def) throw new Error(`${matcher} must be called while an intent is running`)
  return def
}
;(globalThis as Record<symbol, unknown>)[Symbol.for('intended.snapshot')] = (value: unknown, name?: string) => {
  const def = runningDef('toMatchSnapshot')
  return snapshots.match({ id: def.id, absFile: resolve(init.root, def.file) }, value, name)
}
// ponytail: the stored literal arrives as the matcher argument, so only writes need the source.
;(globalThis as Record<symbol, unknown>)[Symbol.for('intended.inlineSnapshot')] = (value: unknown, stored: string | undefined, at: { file: string; line: number; column: number }) => {
  return snapshots.matchInline({ id: runningDef('toMatchInlineSnapshot').id }, value, stored, at)
}
const imported = new Map<string, Promise<{ ids: string[]; error?: { message: string; stack?: string } }>>()

const emit = (event: Unversioned<RunEvent>) => send({ type: 'event', event })

// Node queues this warning before the worker module runs; preserve all other warning handlers.
const warningListeners = process.listeners('warning')
process.removeAllListeners('warning')
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && warning.message === 'Transform Types is an experimental feature and might change at any time') return
  for (const listener of warningListeners) listener.call(process, warning)
})

// Route test output into the event stream, attributed to the running intent when unambiguous.
for (const stream of ['stdout', 'stderr'] as const) {
  process[stream].write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const id = currentIntent.getStore() ?? (runningIds.size === 1 ? [...runningIds][0] : undefined)
    emit({ type: 'log', stream, text: typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(), worker: init?.index ?? -1, ...(id ? { id } : {}) })
    const cb = rest.find((x) => typeof x === 'function') as (() => void) | undefined
    cb?.()
    return true
  }) as typeof process.stdout.write
}

const onFatal = (error: unknown) => {
  if (error === SKIP) return
  if (running.size === 0) {
    emit({ type: 'log', stream: 'stderr', text: `uncaught error outside any intent: ${error instanceof Error ? error.stack : String(error)}\n`, worker: init?.index ?? -1 })
    return
  }
  for (const r of running) r.fail(error, running.size > 1)
}
process.on('uncaughtException', onFatal)
process.on('unhandledRejection', onFatal)

/** Waits for async feature bodies, bounded by the intent timeout so a body that never settles cannot hang the run. */
async function settle(pending: Promise<unknown>[]) {
  const ms = init.debug ? 0 : init.timeout
  if (!ms) return void (await Promise.all(pending))
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`an async feature() body did not settle within ${ms}ms`)), ms)
  })
  try {
    await Promise.race([Promise.all(pending), late])
  } finally {
    clearTimeout(timer)
  }
}

function importFile(file: string) {
  let pending = imported.get(file)
  if (!pending) {
    pending = (async () => {
      // Intents are only ever added, in order, so this file's are the ones past the current count.
      const before = registry.intents.size
      registry.loading = rel(file)
      try {
        if (init.environment && init.environment !== 'node') await (closeDom ??= startDom(init.root, init.environment))
        const url = pathToFileURL(file).href
        // Native require avoids Node 24's hooked import(CJS) loader, which cannot reliably require ESM.
        if (isCommonJsEntry(file)) createRequire(import.meta.url)(file)
        else await import(url)
        // Async feature bodies, including ones they start in turn. ponytail: one pending list per worker, fine while files load one at a time.
        while (registry.pending.length) await settle(registry.pending.splice(0))
      } catch (err) {
        registry.pending.length = 0
        // Node rethrows one cached error to every later importer of a failed module, so a hint is added once.
        if (!init.transformTypes && err instanceof Error) {
          const hint = (err as NodeJS.ErrnoException).code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX' ? '\nSet transformTypes: true in intended.config.ts to run enums and parameter properties.'
            : err instanceof SyntaxError && /does not provide an export named/.test(err.message) && /\.[cm]?tsx?:\d/.test(err.stack ?? '') ? '\nSet transformTypes: true in intended.config.ts to drop imports used only as types.'
            : undefined
          if (hint && !err.message.endsWith(hint)) err.message += hint
        }
        const info = toErrorInfo(err, init.root)
        return { ids: [], error: { message: info.message, ...(info.stack ? { stack: info.stack } : {}) } }
      } finally {
        registry.loading = undefined
      }
      return { ids: [...registry.intents.keys()].slice(before) }
    })()
    imported.set(file, pending)
  }
  return pending
}

const rel = (file: string) => posixRelative(init.root, file)

async function discover(files: string[]) {
  const intents: IntentMeta[] = []
  const sources: Record<string, string> = {}
  const errors: Array<{ file: string; message: string; stack?: string }> = []
  // Sequential on purpose: declaration order inside the registry must follow file order.
  for (const file of files) {
    const { ids, error } = await importFile(file)
    if (error) errors.push({ file: rel(file), ...error })
    for (const id of ids) {
      const def = registry.intents.get(id)!
      const unknown = def.uses?.filter((name) => !Object.hasOwn(init.limits ?? {}, name))
      if (unknown?.length) {
        errors.push({ file: rel(file), message: `intent "${def.title}" uses unknown limit(s): ${unknown.join(', ')}. Define them in config limits.` })
        continue
      }
      intents.push(toMeta(def))
      sources[id] = file
    }
  }
  send({ type: 'discovered', intents, sources, errors })
}

/** All attempts agree: their status. Mixed pass and fail: flaky. */
function aggregate(outcomes: Status[]): Status {
  const failing = outcomes.filter((s) => FAILING.has(s)).length
  return outcomes.at(-1) !== 'skipped' && failing > 0 && outcomes.includes('passed') ? 'flaky' : outcomes.at(-1)!
}

async function runIntent(def: IntentDef) {
  let retryLimit = def.retries ?? init.retries
  let max = init.repeat > 1 ? init.repeat : init.debug ? 1 : retryLimit + 1
  const outcomes: Status[] = []
  for (let attempt = 1; attempt <= max; attempt++) {
    if (stopped && attempt === 1) return
    const limited = !!def.uses?.length && def.mode !== 'skip' && def.mode !== 'todo'
    if (limited) {
      const granted = await new Promise<boolean>((resolve) => {
        acquiring.set(def.id, resolve)
        send({ type: 'limit:acquire', id: def.id })
      })
      if (!granted) return
      if (stopped && attempt === 1) {
        send({ type: 'limit:release', id: def.id })
        return
      }
    }
    runningIds.add(def.id)
    snapshots.reset(def.id, attempt)
    const result = await currentIntent.run(def.id, () => executeIntent(
      def,
      {
        root: init.root,
        runId: init.runId,
        seed: init.seed,
        attempt,
        worker: { index: init.index, port: init.port },
        defaultTimeout: init.timeout,
        retryLimit,
        ...(init.debug ? { debug: true } : {}),
        emit,
        ...(redact ? { redact } : {}),
      },
      running,
    )).finally(() => {
      runningIds.delete(def.id)
      if (limited) send({ type: 'limit:release', id: def.id })
    })
    retryLimit = result.retries ?? retryLimit
    max = init.repeat > 1 ? init.repeat : init.debug ? 1 : retryLimit + 1
    outcomes.push(result.status)
    const failing = FAILING.has(result.status)
    const final = init.repeat > 1 ? attempt === max : !failing || attempt >= max
    let status = final ? aggregate(outcomes) : result.status
    let error = result.error
    // Skipped and todo attempts did not run, so they count toward neither side of the rate.
    const ran = outcomes.filter((s) => s !== 'skipped' && s !== 'todo')
    const passes = ran.filter((s) => s === 'passed').length
    if (final && init.repeat > 1 && init.passRate !== undefined && passes < ran.length) {
      status = passes / ran.length >= init.passRate ? 'flaky' : 'failed'
      if (status === 'failed') error = { message: `passed ${passes} of ${ran.length} attempts; requires a pass rate of ${Number((init.passRate * 100).toPrecision(15))}%` }
    }
    emit({
      type: 'intent:end',
      id: def.id,
      title: def.title,
      file: def.file,
      loc: def.loc,
      status,
      durationMs: result.durationMs,
      attempt,
      final,
      ...(status !== result.status ? { attemptStatus: result.status } : {}),
      artifacts: result.artifacts,
      ...(result.metrics ? { metrics: result.metrics } : {}),
      ...(error ? { error } : {}),
      ...(result.context !== undefined ? { context: result.context as never } : {}),
    })
    if (final) {
      if (FAILING.has(status) && init.bail && ++failures >= init.bail) stopped = true
      return
    }
  }
}

async function runBatch(ids: string[], files: string[]) {
  for (const file of files) await importFile(file)
  const defs: IntentDef[] = []
  for (const id of ids) {
    const def = registry.intents.get(id)
    if (def) defs.push(def)
    else {
      emit({ type: 'intent:start', id, title: id, file: id.split('::')[0]!, worker: init.index, attempt: 1 })
      emit({ type: 'intent:end', id, title: id, file: id.split('::')[0]!, loc: '', status: 'crashed', durationMs: 0, attempt: 1, final: true, artifacts: [], error: { message: `intent "${id}" was not declared when its file was imported on worker ${init.index}` } })
    }
  }
  // Consecutive concurrent intents run together, up to maxConcurrency; everything else runs one at a time.
  for (let i = 0; i < defs.length && !stopped; ) {
    // Yield to the message queue so a coordinator 'stop' is seen between intents.
    await new Promise((r) => setImmediate(r))
    if (stopped) break
    if (!defs[i]!.concurrent) {
      await runIntent(defs[i++]!)
      continue
    }
    const group: IntentDef[] = []
    while (i < defs.length && defs[i]!.concurrent && group.length < init.maxConcurrency) group.push(defs[i++]!)
    await Promise.all(group.map(runIntent))
  }
  send({ type: 'done' })
}

onMessage(async (msg) => {
  switch (msg.type) {
    case 'init': {
      init = msg
      registry.root = msg.root
      runtime.root = msg.root
      runtime.worker = { index: msg.index, port: msg.port }
      registerModuleDetection()
      if (msg.configPath) {
        const config = await loadConfig(msg.configPath)
        redact = config.redact
        registerAliases(config.alias, dirname(msg.configPath))
      }
      registerExtensionResolution(!!msg.resolveExtensions)
      if (msg.transformTypes) registerTypeImportElision()
      registerJsx()
      // Last, so resolution inside a mockImport generation goes through the hooks above.
      registerModuleMocks()
      if (msg.coverage) await startCoverage()
      snapshots = new SnapshotMatcher({ update: !!msg.updateSnapshots, ci: !!msg.ci, report: (report) => send({ type: 'snapshot', report }) })
      send({ type: 'ready' })
      break
    }
    case 'stop':
      stopped = true
      break
    case 'limit:granted':
      acquiring.get(msg.id)?.(msg.granted)
      acquiring.delete(msg.id)
      break
    case 'handles':
      runtime.runHandles = msg.runHandles
      break
    case 'discover':
      return discover(msg.files)
    case 'run':
      return runBatch(msg.ids, msg.files)
    case 'shutdown':
      await teardownWorkerEnvironments()
      if (closeDom) {
        try {
          const close = await closeDom.catch(() => undefined)
          await close?.()
        } catch (error) {
          emit({ type: 'run:error', message: `DOM teardown failed: ${error instanceof Error ? error.message : String(error)}` })
        }
      }
      // bye even if coverage fails, or the coordinator waits out its grace period for this worker.
      try {
        if (init?.coverage) send({ type: 'coverage', coverage: await takeCoverage(init.root) })
      } finally {
        send({ type: 'bye' })
      }
      if (isMainThread) process.disconnect?.()
      else parentPort!.close()
  }
})
