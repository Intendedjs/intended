import { poll } from './wait.ts'
import { Stubs } from './stubs.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { MockTracker } from 'node:test'
import { stripVTControlCharacters, types } from 'node:util'
import type { Artifact, ErrorInfo, RunEvent, Status, Unversioned } from './events.ts'
import { SKIP, fnv1a, type IntentDef, type StepDef, type Tools } from './dsl.ts'
import { diffLines } from './diff.ts'
import { pretty, short, snapshot, type Redact } from './format.ts'
import { seededRandom } from './random.ts'
import { cleanStack, userLocation } from './stack.ts'
import { Clock } from './clock.ts'
import type { Assertions } from './expect.ts'

// expect counts matchers into the running intent's steps, even with intents running concurrently. A global symbol, as
// for snapshots, so an expect from another copy of the package counts too.
const assertionScope = new AsyncLocalStorage<Assertions>()
;(globalThis as Record<symbol, unknown>)[Symbol.for('intended.assertions')] = () => assertionScope.getStore()

// Intent, step and cleanup deadlines must keep running while user timers are mocked.
const realSetTimeout = setTimeout
const realClearTimeout = clearTimeout

export interface ExecOptions {
  root: string
  runId: string
  seed: number
  attempt: number
  worker: { index: number; port: number }
  retryLimit?: number
  defaultTimeout: number
  /** Debugging (`--inspect`): intent and step timeouts are ignored; `defaultTimeout` is effectively infinite. */
  debug?: boolean
  redact?: Redact
  emit(event: Unversioned<RunEvent>): void
}

/** Lets the worker route uncaught errors into the intents that are running. */
export interface Running {
  fail(error: unknown, ambiguous: boolean): void
}

class TimeoutError extends Error {
  override name = 'TimeoutError'
}

class FatalError extends Error {
  readonly original: unknown
  readonly ambiguous: boolean
  constructor(original: unknown, ambiguous: boolean) {
    super('uncaught error')
    this.original = original
    this.ambiguous = ambiguous
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function rerunCommand(id: string): string {
  return `intended run --id '${id.replaceAll("'", `'\\''`)}'`
}

export async function executeIntent(def: IntentDef, opts: ExecOptions, running: Set<Running>): Promise<{ status: Status; durationMs: number; error?: ErrorInfo; artifacts: Artifact[]; metrics?: Record<string, number>; context?: unknown; retries?: number }> {
  const started = performance.now()
  const { emit, attempt } = opts
  emit({ type: 'intent:start', id: def.id, title: def.title, file: def.file, worker: opts.worker.index, attempt, ...(def.loc ? { loc: def.loc } : {}), ...(def.features.length ? { features: def.features } : {}) })

  if (def.mode === 'skip' || def.mode === 'todo') {
    return { status: def.mode === 'skip' ? 'skipped' : 'todo', durationMs: 0, artifacts: [] }
  }

  const timeoutMs = opts.debug ? opts.defaultTimeout : (def.timeout ?? opts.defaultTimeout)
  const controller = new AbortController()
  const timer = realSetTimeout(() => controller.abort(new TimeoutError(`intent timed out after ${timeoutMs}ms`)), timeoutMs)
  const handle: Running = { fail: (error, ambiguous) => controller.abort(new FatalError(error, ambiguous)) }
  running.add(handle)

  const cleanups: Array<(outcome: { status: Status }) => unknown> = []
  const afterSteps: Array<Parameters<Tools['afterStep']>[0]> = []
  const artifacts: Artifact[] = []
  const metrics: Record<string, number> = Object.create(null)
  let active = true
  let retryLimit = opts.retryLimit ?? def.retries ?? 0
  function retries(): number
  function retries(count: number): void
  function retries(count?: number): number | void {
    if (!active) throw new Error('t.retries() is only available during intent steps')
    if (arguments.length === 0) return retryLimit
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new RangeError('retries must be a nonnegative safe integer')
    retryLimit = count
  }
  const tools: Tools = {
    id: def.id,
    title: def.title,
    attempt,
    signal: controller.signal,
    worker: opts.worker,
    namespace: `ns${fnv1a(`${opts.runId}|${def.id}|${attempt}`)}`,
    random: seededRandom(Number.parseInt(fnv1a(`${opts.seed}|${def.id}|${attempt}`), 36)),
    skip: () => {
      if (!active) throw new Error('t.skip() is only available during intent steps')
      if (controller.signal.aborted) throw controller.signal.reason
      controller.abort(SKIP)
      throw SKIP
    },
    retries,
    metric: (name, value) => {
      if (!active) throw new Error('t.metric() is only available during intent steps')
      if (typeof name !== 'string' || !name.trim()) throw new TypeError('metric name must be a non-empty string')
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('metric value must be a finite number')
      metrics[name] = value
    },
    cleanup: (fn) => void cleanups.push(fn),
    afterStep: (check) => void afterSteps.push(check),
    attach: (name, path, contentType) => void artifacts.push({ name, path, ...(contentType ? { contentType } : {}) }),
    get mock() {
      // Loaded on first use only: most intents never mock.
      if (!tracker) {
        const { mock } = process.getBuiltinModule('node:test')
        tracker = new (mock.constructor as new () => MockTracker)()
      }
      return tracker
    },
    get clock() { return clock ??= new Clock(tools.mock.timers) },
    waitFor: (callback, options) => poll(callback, options, false, controller.signal),
    waitUntil: (callback, options) => poll(callback, options, true, controller.signal),
    stubGlobal: (key, value) => (stubs ??= new Stubs()).global(key, value),
    stubEnv: (key, value) => (stubs ??= new Stubs()).env(key, value),
    unstubAllGlobals: () => stubs?.restoreGlobals(),
    unstubAllEnvs: () => stubs?.restoreEnv(),
  }
  let stubs: Stubs | undefined
  let tracker: MockTracker | undefined
  let clock: Clock | undefined

  let ctx: Record<string, unknown> = Object.freeze({ ...def.start })
  let status: Status = 'passed'
  let error: ErrorInfo | undefined
  let blocked = false
  const counted: Assertions = { count: 0 }

  for (const [index, s] of def.steps.entries()) {
    const t0 = performance.now()
    const mark = cleanups.length
    let stepStatus: Status = 'passed'
    let stepError: ErrorInfo | undefined
    if (blocked || controller.signal.aborted) {
      stepStatus = 'blocked'
    } else {
      const checks = afterSteps.slice()
      try {
        const { value, caught, check } = await assertionScope.run(counted, () => runStep(opts.debug ? { ...s, timeout: undefined } : s, ctx, tools, controller, async (status) => {
          for (const check of checks) {
            try {
              await check({ index, kind: s.kind, title: s.title, status })
            } catch (err) {
              if (status === 'passed') throw err
            }
          }
        }))
        if (s.catching && !caught) {
          stepStatus = 'failed'
          stepError = { message: `expected "${s.title}" to throw, but it returned ${short(value)}` }
        } else if (s.kind !== 'then' && isPlainObject(value)) {
          ctx = merge(ctx, value, cleanups, mark)
        }
        if (check) throw check.error
      } catch (err) {
        if (controller.signal.reason === SKIP) {
          stepStatus = 'skipped'
        } else {
          const reason = controller.signal.aborted ? controller.signal.reason : err
          stepStatus = reason instanceof TimeoutError ? 'timeout' : 'failed'
          stepError = toErrorInfo(reason, opts.root)
        }
      }
    }
    if (controller.signal.reason === SKIP && stepStatus !== 'blocked') stepStatus = 'skipped'
    if (stepStatus === 'skipped') {
      if (status === 'passed') status = 'skipped'
      blocked = true
    }
    if (stepStatus === 'timeout' || stepStatus === 'failed') {
      if (status !== 'timeout') status = stepStatus
      error ??= stepError
      // given/when failures and timeouts block the rest; then failures are soft.
      if (s.kind !== 'then' || stepStatus === 'timeout') blocked = true
    }
    emit({
      type: 'step:end',
      id: def.id,
      index,
      kind: s.kind,
      keyword: s.keyword,
      title: s.title,
      status: stepStatus,
      durationMs: Math.round(performance.now() - t0),
      attempt,
      ...(s.loc ? { loc: s.loc } : {}),
      ...(stepError ? { error: stepError } : {}),
    })
  }

  active = false
  realClearTimeout(timer)
  running.delete(handle)
  const plural = (n: number) => `${n} assertion${n === 1 ? '' : 's'}`
  const miscount = counted.expected !== undefined && counted.count !== counted.expected ? `expected ${plural(counted.expected)} to run, but ${counted.count} did`
    : counted.any && !counted.count ? 'expected at least one assertion to run, but none did' : undefined
  if (miscount && status === 'passed') {
    status = 'failed'
    error = { message: miscount }
  }

  for (const fn of cleanups.reverse()) {
    try {
      await withTimeout(Promise.resolve().then(() => fn({ status })), timeoutMs, 'cleanup')
    } catch (err) {
      if (status === 'passed' || status === 'skipped') status = 'failed'
      error ??= { ...toErrorInfo(err, opts.root), message: `cleanup failed: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
  // After the cleanups, which may still rely on what was mocked.
  clock?.uninstall()
  tracker?.reset()
  stubs?.restore()

  return {
    status,
    retries: retryLimit,
    durationMs: Math.round(performance.now() - started),
    artifacts,
    ...(Object.keys(metrics).length ? { metrics } : {}),
    ...(error ? { error } : {}),
    ...(status !== 'passed' ? { context: snapshot(ctx, opts.redact) } : {}),
  }
}

/**
 * Merges a step's plain-object return into a new frozen context. Disposable values are disposed
 * at the end, *after* the cleanups the same step registered (inserted at `mark`), because those
 * cleanups may still need the resource (for example saving a trace before a browser context closes).
 */
function merge(ctx: Record<string, unknown>, value: Record<string, unknown>, cleanups: Array<(outcome: { status: Status }) => unknown>, mark: number) {
  const disposals: Array<() => unknown> = []
  for (const v of Object.values(value)) {
    if (v && typeof v === 'object') {
      const dispose = (v as AsyncDisposable)[Symbol.asyncDispose] ?? (v as Disposable)[Symbol.dispose]
      if (typeof dispose === 'function') disposals.push(() => dispose.call(v))
    }
  }
  cleanups.splice(mark, 0, ...disposals)
  return Object.freeze({ ...ctx, ...value })
}

async function runStep(s: StepDef, ctx: Record<string, unknown>, t: Tools, controller: AbortController, after: (status: Status) => Promise<void>): Promise<{ value: unknown; caught: boolean; check?: { error: unknown } }> {
  const work = Promise.resolve().then(() => s.run(ctx, t))
  work.catch(() => {}) // a late rejection after abort must not surface as unhandled
  const aborted = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) reject(controller.signal.reason)
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
  })
  aborted.catch(() => {})
  let stepTimer: NodeJS.Timeout | undefined
  if (s.timeout) stepTimer = realSetTimeout(() => controller.abort(new TimeoutError(`step "${s.title}" timed out after ${s.timeout}ms`)), s.timeout)
  try {
    let value: unknown
    let caught = false
    let failed = false
    let error: unknown
    let status: Status = 'passed'
    try {
      value = await Promise.race([work, aborted])
      if (s.catching) status = 'failed'
    } catch (err) {
      if (s.catching && !controller.signal.aborted) {
        value = { error: err }
        caught = true
      } else {
        failed = true
        error = controller.signal.aborted ? controller.signal.reason : err
        status = error === SKIP ? 'skipped' : error instanceof TimeoutError ? 'timeout' : 'failed'
      }
    }
    // A failing check is returned, not thrown, so the caller still registers disposal of what the step returned.
    let check: { error: unknown } | undefined
    if (status !== 'skipped') {
      try {
        await Promise.race([Promise.resolve().then(() => after(status)), aborted])
      } catch (err) {
        if (status === 'passed') check = { error: err }
      }
    }
    if (failed) throw error
    return { value, caught, check }
  } finally {
    realClearTimeout(stepTimer)
  }
}

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => (timer = realSetTimeout(() => reject(new TimeoutError(`${what} timed out after ${ms}ms`)), ms)))])
  } finally {
    realClearTimeout(timer)
  }
}


export function toErrorInfo(err: unknown, root: string): ErrorInfo {
  let ambiguous = false
  if (err instanceof FatalError) {
    ambiguous = err.ambiguous
    err = err.original
  }
  // A DOM implementation's errors come from its own realm and fail instanceof Error.
  if (!(err instanceof Error) && !types.isNativeError(err)) return { message: `non-error thrown: ${short(err)}`, ...(ambiguous ? { ambiguous } : {}) }
  const e = err as Error & { expected?: unknown; actual?: unknown; diff?: string; code?: string; operator?: string; showDiff?: boolean; matcherResult?: { expected?: unknown; actual?: unknown } }
  // Playwright-style messages carry ANSI codes and a long "Call log"; keep the diagnosis, drop the noise.
  const info: ErrorInfo = { message: stripVTControlCharacters(e.message).split('\n\nCall log:')[0]!.trimEnd() }
  if (e.name && e.name !== 'Error' && e.name !== 'AssertionError') info.name = e.name
  if (e.code === 'ERR_ASSERTION') {
    // node:assert: keep only the first line of its message; we render our own diff.
    info.message = e.message.split('\n')[0]!.replace(/:$/, '') || 'assertion failed'
    if ('expected' in e) info.expected = short(e.expected)
    if ('actual' in e) info.actual = short(e.actual)
    if (/deep|strict|equal/i.test(e.operator ?? '') && typeof e.expected === 'object') info.diff = diffLines(pretty(e.expected), pretty(e.actual))
  } else if ('showDiff' in e) {
    // Chai: values are raw; its message already reads well.
    if (e.expected !== undefined) info.expected = short(e.expected)
    if (e.actual !== undefined) info.actual = short(e.actual)
    if (e.showDiff && typeof e.expected === 'object' && e.expected !== null) info.diff = diffLines(pretty(e.expected), pretty(e.actual))
  } else if (e.matcherResult) {
    if (e.matcherResult.expected !== undefined) info.expected = short(e.matcherResult.expected)
    if (e.matcherResult.actual !== undefined) info.actual = short(e.matcherResult.actual)
  } else {
    if (typeof e.expected === 'string') info.expected = e.expected
    if (typeof e.actual === 'string') info.actual = e.actual
    if (typeof e.diff === 'string') info.diff = e.diff
  }
  const loc = userLocation(e.stack, root)
  if (loc) info.loc = loc
  const stack = cleanStack(e.stack, root)
  if (stack) info.stack = stack
  if (ambiguous) info.ambiguous = true
  return info
}
