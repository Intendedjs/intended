import { AsyncLocalStorage } from 'node:async_hooks'
import type { MockTracker } from 'node:test'
import type { Clock } from './clock.ts'
import type { WaitOptions } from './wait.ts'
import type { IntentMeta, Keyword, Status, StepKind } from './events.ts'
import { short } from './format.ts'
import { userLocation } from './stack.ts'

/** Framework services for the running intent. Passed to every step as the second argument. */
export interface Tools {
  /** Stable intent ID. */
  readonly id: string
  readonly title: string
  /** 1-based attempt number (retries and --repeat). */
  readonly attempt: number
  /** Aborted when the intent is skipped or times out. Pass it to fetch, Playwright, timers and so on. */
  readonly signal: AbortSignal
  /** Worker index (0-based) and a per-worker port range start (basePort + index × 10). */
  readonly worker: { readonly index: number; readonly port: number }
  /** Unique per intent attempt. Use it to namespace data (tenant IDs, emails, schemas) so parallel intents never collide. */
  readonly namespace: string
  /** Seeded PRNG in [0, 1). Same seed and intent ID give the same sequence. */
  random(): number
  /** Stop this intent as skipped. Registered cleanups still run. */
  skip(): never
  /** Read or change the retry budget for this intent (additional attempts after failure). */
  retries(): number
  retries(count: number): void
  /** Record a finite number; the last value for each name wins within an attempt. */
  metric(name: string, value: number): void
  /** Register teardown. Runs LIFO after the intent ends, whatever happened. */
  cleanup(fn: (outcome: { status: Status }) => unknown): void
  /**
   * Run `check` after each later step of this intent that ran. If the step passed and `check` throws, the step fails with
   * the error, exactly as if the step itself had thrown. Checks run in registration order and are dropped when the attempt ends.
   */
  afterStep(check: (step: { readonly index: number; readonly kind: StepKind; readonly title: string; readonly status: Status }) => unknown): void
  /** Attach a file (trace, screenshot, log) to this intent's result. */
  attach(name: string, path: string, contentType?: string): void
  /**
   * Node's built-in mock tracker (`node:test`), private to this intent: `t.mock.fn()`, `t.mock.method(obj, 'name')`,
   * `t.mock.timers.enable()`. Everything is restored when the intent ends, after its cleanups.
   */
  readonly mock: MockTracker
  /** Fake timers with async promise draining. Installed explicitly and restored after cleanups. */
  readonly clock: Clock
  /**
   * Calls `callback` until it stops throwing, then resolves with its value, as `vi.waitFor` does. Options: a timeout in
   * ms, or `{ timeout, interval, message }` (default 1000 and 50). Real time, even under `t.clock`; stops when the intent aborts.
   */
  waitFor<T>(callback: () => T | PromiseLike<T>, options?: WaitOptions): Promise<Awaited<T>>
  /** Calls `callback` until it returns a truthy value, as `vi.waitUntil` does. A throw fails at once. */
  waitUntil<T>(callback: () => T | PromiseLike<T>, options?: WaitOptions): Promise<Awaited<T>>
  /** Replace a global for this intent. Restored when the intent ends, after its cleanups. */
  stubGlobal(key: PropertyKey, value: unknown): void
  /** Set or (with `undefined`) delete an environment variable for this intent. Restored after its cleanups. */
  stubEnv(key: string, value: string | boolean | undefined): void
  /** Restore stubbed globals now. */
  unstubAllGlobals(): void
  /** Restore stubbed environment variables now. */
  unstubAllEnvs(): void
}

export interface StepOptions {
  /** Per-step timeout in ms. */
  timeout?: number
}

export type StepFn<C, R> = (ctx: Readonly<C>, t: Tools) => R

declare const STEP: unique symbol
/** A reusable step. `In` is the context the step requires; `R` is what it returns. */
export interface Step<In, R> {
  readonly title: string
  readonly run: (ctx: In, t: Tools) => R
  readonly timeout?: number
  readonly [STEP]?: true
}

declare const CTX: unique symbol
declare const IN: unique symbol
const GROUP = Symbol.for('intended.steps')
const DEFINED = Symbol.for('intended.steps.loc')

/**
 * A reusable group of steps from `steps()`, all of one kind: setup goes in `.given()`, actions in `.when()`, checks in
 * `.then()`. Each step runs and reports on its own. `In` is the context the group requires; `Out` what it leaves.
 */
export interface Steps<In, Out, K extends StepKind> {
  readonly title: string
  readonly kind: K
  readonly [IN]?: (ctx: In) => void
  readonly [CTX]?: Out
}

type Simplify<T> = { [K in keyof T]: T[K] } & {}
type IsAny<T> = 0 extends 1 & T ? true : false

/** Context after a step returns `R`: plain-object returns merge (later keys win), everything else is ignored. */
export type Merge<C, R> =
  IsAny<R> extends true
    ? C
    : [R] extends [never]
      ? C
      : Awaited<R> extends infer A
        ? A extends Record<string, unknown>
          ? Simplify<Omit<C, keyof A> & A>
          : C
        : C

export interface When<C> {
  <R>(title: string, fn: StepFn<C, R>, options?: StepOptions): AfterWhen<Merge<C, R>>
  <R>(step: Step<C, R>): AfterWhen<Merge<C, R>>
  <O>(group: Steps<C, O, 'when'>): AfterWhen<Merge<C, O>>
  /** Runs `fn` expecting it to throw; stores the error as `ctx.error`. Fails if nothing is thrown. */
  catching(title: string, fn: StepFn<C, unknown>, options?: StepOptions): AfterWhen<Merge<C, { error: unknown }>>
}

export interface Then<C, Next> {
  (title: string, fn: StepFn<C, unknown>, options?: StepOptions): Next
  (step: Step<C, unknown>): Next
  (group: Steps<C, unknown, 'then'>): Next
}

export interface Given<C> {
  <R>(title: string, fn: StepFn<C, R>, options?: StepOptions): AfterGiven<Merge<C, R>>
  <R>(step: Step<C, R>): AfterGiven<Merge<C, R>>
  <O>(group: Steps<C, O, 'given'>): AfterGiven<Merge<C, O>>
}

export interface IntentStart<C = {}> {
  readonly [CTX]?: C
  given: Given<C>
  when: When<C>
  then: Then<C, AfterThen<C>>
}

export interface AfterGiven<C> extends IntentStart<C> {
  and: Given<C>
  but: Given<C>
}

export interface AfterWhen<C> {
  readonly [CTX]?: C
  when: When<C>
  and: When<C>
  but: When<C>
  then: Then<C, AfterThen<C>>
}

export interface AfterThen<C> {
  readonly [CTX]?: C
  then: Then<C, AfterThen<C>>
  and: Then<C, AfterThen<C>>
  but: Then<C, AfterThen<C>>
}

export interface IntentOptions {
  /** Named resources to acquire for each attempt, from config `limits`. */
  uses?: string[]
  /** Override the configured retry budget. Zero disables retries for this intent. */
  retries?: number
  tags?: string[]
  /** Intent timeout in ms (default 5000 or config `timeout`). */
  timeout?: number
}

export interface StepDef {
  kind: StepKind
  keyword: Keyword
  title: string
  run: (ctx: Record<string, unknown>, t: Tools) => unknown
  timeout?: number
  catching?: boolean
  loc?: string
  group?: { title: string; loc?: string; defined?: string }
}

export interface IntentDef extends Omit<IntentMeta, 'steps'> {
  steps: StepDef[]
  /** Starting context: the row of a table intent. Not part of the serializable meta. */
  start?: Record<string, unknown>
}

interface Registry {
  root: string
  intents: Map<string, IntentDef>
  /** Async feature bodies still running; the loader waits for them before the file counts as loaded. */
  pending: Promise<unknown>[]
  /**
   * The intent file being loaded. Intents belong to it even when a helper in another file declares them,
   * so shared tests show up, run and get IDs under each file that uses them.
   */
  loading?: string
}

export const SKIP = Symbol.for('intended.skip')

const KEY = Symbol.for('intended.registry')
const g = globalThis as { [KEY]?: Registry }
export const registry: Registry = (g[KEY] ??= { root: process.cwd(), intents: new Map(), pending: [] })

type FeatureScope = { names: string[]; locs: string[] }
// Async local, so intents declared after an `await` in a feature body still land in that feature.
const featureScope = new AsyncLocalStorage<FeatureScope>()
const NO_FEATURE: FeatureScope = { names: [], locs: [] }

const RANK: Record<StepKind | 'start', number> = { start: -1, given: 0, when: 1, then: 2 }

class DeclarationError extends Error {
  override name = 'DeclarationError'
}

type AnyFn = (ctx: Record<string, unknown>, t: Tools) => unknown

function isStep(x: unknown): x is Step<unknown, unknown> {
  return typeof x === 'object' && x !== null && typeof (x as Step<unknown, unknown>).run === 'function'
}

/** Runtime builder behind every typed phase interface. */
class Builder {
  private phase: StepKind | 'start' = 'start'
  readonly when: (...args: unknown[]) => Builder
  private readonly def: IntentDef
  private readonly interpolate: (title: string) => string
  constructor(def: IntentDef, interpolate: (title: string) => string = (t) => t) {
    this.def = def
    this.interpolate = interpolate
    this.when = Object.assign((...args: unknown[]) => this.add('when', 'when', args), {
      catching: (title: string, fn: AnyFn, options?: StepOptions) => this.add('when', 'when', [title, fn, options], true),
    })
  }
  given(...args: unknown[]) {
    return this.add('given', 'given', args)
  }
  then(...args: unknown[]) {
    return this.add('then', 'then', args)
  }
  and(...args: unknown[]) {
    return this.continue('and', args)
  }
  but(...args: unknown[]) {
    return this.continue('but', args)
  }
  private continue(keyword: 'and' | 'but', args: unknown[]) {
    if (this.phase === 'start') throw new DeclarationError(`${keyword}() needs a previous step in "${this.def.title}"`)
    return this.add(this.phase, keyword, args)
  }
  private add(kind: StepKind, keyword: Keyword, args: unknown[], catching = false): Builder {
    if (RANK[kind] < RANK[this.phase])
      throw new DeclarationError(`"${this.def.title}": ${kind} cannot follow ${this.phase}. Order is given → when → then.`)
    const [first, fn, options] = args as [unknown, AnyFn | undefined, StepOptions | undefined]
    if (isGroup(first)) return this.addGroup(kind, keyword, first)
    const s = isStep(first)
      ? { title: first.title, run: first.run as AnyFn, timeout: first.timeout }
      : { title: String(first), run: fn, timeout: options?.timeout }
    if (typeof s.run !== 'function') throw new DeclarationError(`"${this.def.title}": ${keyword}("${s.title}") needs a function`)
    const loc = userLocation(new Error().stack, registry.root)
    this.def.steps.push({ kind, keyword, title: this.interpolate(s.title), run: s.run, ...(s.timeout ? { timeout: s.timeout } : {}), ...(catching ? { catching } : {}), ...(loc ? { loc } : {}) })
    this.phase = kind
    return this
  }
  private addGroup(kind: StepKind, keyword: Keyword, group: Group): Builder {
    const defs = group[GROUP]
    if (group.kind !== kind) throw new DeclarationError(`"${this.def.title}": steps("${group.title}") holds ${group.kind} steps, so it goes in .${group.kind}()`)
    const loc = userLocation(new Error().stack, registry.root)
    const defined = group[DEFINED]
    const info = { title: this.interpolate(group.title), ...(loc ? { loc } : {}), ...(defined ? { defined } : {}) }
    // The group's steps keep their own titles and locations; the first takes the keyword it was added with.
    defs.forEach((s, i) => this.def.steps.push({ ...s, keyword: i ? s.keyword : keyword, title: this.interpolate(s.title), group: info }))
    this.phase = kind
    return this
  }
}

type Group = Steps<unknown, unknown, StepKind> & { readonly [GROUP]: StepDef[]; readonly [DEFINED]?: string }
const isGroup = (x: unknown): x is Group => typeof x === 'object' && x !== null && GROUP in x

type CtxOf<R> = R extends { readonly [CTX]?: infer C } ? Exclude<C, undefined> : never
/** What `steps()` returns for a chain: its kind comes from where the chain ends. */
type GroupOf<In, R> = R extends { given: unknown } ? Steps<In, CtxOf<R>, 'given'> : R extends { when: unknown } ? Steps<In, CtxOf<R>, 'when'> : Steps<In, In, 'then'>

/**
 * A reusable group of steps, written like an intent and added to one with `.given(group)`, `.when(group)` or
 * `.then(group)`. Every step in it runs and reports on its own, and editors show where it is written.
 *
 * `const aShopper = steps('a logged-in shopper', (it) => it.given(aUser()).and(loggedIn()))`
 * `const aValidReceipt = steps('a valid receipt', (it: IntentStart<{ receipt: Receipt }>) => it.then(...).and(...))`
 */
export function steps<In = {}, R = unknown>(title: string, build: (it: IntentStart<In>) => R): GroupOf<In, R> {
  const def: IntentDef = { id: '', title, file: '', loc: '', features: [], tags: [], mode: 'run', concurrent: false, steps: [] }
  build(new Builder(def) as unknown as IntentStart<In>)
  if (!def.steps.length) throw new DeclarationError(`steps("${title}") adds no steps`)
  const kinds = [...new Set(def.steps.map((s) => s.kind))]
  if (kinds.length > 1) throw new DeclarationError(`steps("${title}") mixes ${kinds.join(' and ')} steps. A group holds one kind, so it fits in .given(), .when() or .then()`)
  const defined = userLocation(new Error().stack, registry.root)
  return { title, kind: kinds[0]!, [GROUP]: def.steps, ...(defined ? { [DEFINED]: defined } : {}) } as unknown as GroupOf<In, R>
}

/** A reusable step: `step('an account with $10', () => ({ account: new Account(10) }))`. */
export function step<In = {}, R = unknown>(title: string, run: (ctx: In, t: Tools) => R, options?: StepOptions): Step<In, R> {
  return { title, run, ...(options?.timeout ? { timeout: options.timeout } : {}) }
}

/**
 * Groups intents under a label. Labels become part of the intent ID. No hooks, no scope.
 * The body may be async (`feature('users', async () => { const rows = await load(); intent.each(rows)(...) })`):
 * the file finishes loading when it settles. Intents declared after an `await` come after the file's other intents
 * unless the feature is awaited.
 */
export function feature(name: string, body: () => void): void
export function feature(name: string, body: () => Promise<void>): Promise<void>
export function feature(name: string, body: () => void | Promise<void>): void | Promise<void> {
  const outer = featureScope.getStore() ?? NO_FEATURE
  const scope = { names: [...outer.names, name], locs: [...outer.locs, userLocation(new Error().stack, registry.root) ?? ''] }
  const result = featureScope.run(scope, body)
  if (!(result instanceof Promise)) return
  registry.pending.push(result)
  return result
}

type Mode = IntentMeta['mode']
type Body = StepFn<{}, unknown>

function declare(mode: Mode, concurrent: boolean, title: string, options: IntentOptions = {}, extraId = ''): IntentDef {
  const retries = options.retries
  const uses = options.uses
  if (uses !== undefined && (!Array.isArray(uses) || [...uses].some((name) => typeof name !== 'string' || !name.trim()))) throw new DeclarationError('intent uses must be an array of non-empty strings')
  if (retries !== undefined && (!Number.isSafeInteger(retries) || retries < 0)) throw new DeclarationError('intent retries must be a nonnegative safe integer')
  if (typeof title !== 'string' || !title.trim()) throw new DeclarationError('intent() needs a non-empty title')
  const loc = userLocation(new Error().stack, registry.root) ?? 'unknown:0:0'
  const file = registry.loading ?? loc.replace(/:\d+:\d+$/, '')
  const scope = featureScope.getStore() ?? NO_FEATURE
  const features = scope.names
  const id = `${file}::${[...features, title].join(' > ')}${extraId}`
  if (registry.intents.has(id)) throw new DeclarationError(`duplicate intent id "${id}". Titles must be unique within a file and feature; for intents made in a loop, put something unique in the title, such as the index.`)
  const def: IntentDef = {
    id,
    title,
    file,
    loc,
    features,
    ...(scope.locs.every(Boolean) && features.length ? { featureLocs: scope.locs } : {}),
    tags: options.tags ?? [],
    mode,
    concurrent,
    ...(uses?.length ? { uses: [...new Set(uses)] } : {}),
    ...(options.timeout ? { timeout: options.timeout } : {}),
    ...(retries !== undefined ? { retries: retries } : {}),
    steps: [],
  }
  registry.intents.set(id, def)
  return def
}

/** The starting context of a table intent: a plain-object row as it is, any other row as `{ value }`. */
export type RowContext<Row> = Row extends readonly unknown[] ? { value: Row } : Row extends Record<string, unknown> ? Row : { value: Row }

/** `intent.each(rows)` returns this: the same three forms as `intent()`, once per row, with the row as context. */
export interface EachFn<C> {
  (title: string, options?: IntentOptions): IntentStart<C>
  /** Single-step form: `intent.each(rows)('adds $a and $b', ({ a, b, sum }) => expect(a + b).toBe(sum))`. */
  (title: string, body: StepFn<C, unknown>): void
  (title: string, options: IntentOptions, body: StepFn<C, unknown>): void
}

export interface IntentFn {
  (title: string, options?: IntentOptions): IntentStart<{}>
  /** Single-step form for pure checks: reported as one `then` step. */
  (title: string, body: Body): void
  (title: string, options: IntentOptions, body: Body): void
  /**
   * Table intents: one intent per row, with the row as the starting context.
   * Titles (intent and steps) interpolate `$key`, `$a.b`, `$index`; `$$` is a literal `$`.
   * `intent.each(rows)('adds $a and $b', ({ a, b, sum }) => expect(a + b).toBe(sum))`
   */
  each<Row>(rows: readonly Row[]): EachFn<Simplify<RowContext<Row>>>
}

/** `intent(title, fn, options)` would silently drop the options (a timeout, tags), so it is an error. */
function checkArgs(title: string, a: unknown, b: unknown) {
  if (typeof a === 'function' && b !== undefined) throw new DeclarationError(`intent("${title}"): options go before the function, as intent(title, options, fn)`)
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)

/** Replaces `$key`, `$a.b` and `$index` with values from the row; `$$` is a literal `$`. */
function interpolator(start: Record<string, unknown>, index: number): (text: string) => string {
  return (text) =>
    text.replace(/\$\$|\$(\d+|[A-Za-z_]\w*(?:\.\w+)*)/g, (match, path: string | undefined) => {
      if (match === '$$') return '$'
      // `$5` is a price, not a key.
      if (!path || /^\d/.test(path)) return match
      if (path === 'index') return String(index)
      let value: unknown = start
      for (const key of path.split('.')) {
        if (value === null || (typeof value !== 'object' && typeof value !== 'function') || !(key in value))
          throw new DeclarationError(`"${text}": $${path} is not in the row (keys: ${Object.keys(start).join(', ')}). Write $$ for a literal $.`)
        value = (value as Record<string, unknown>)[key]
      }
      return typeof value === 'string' ? value : short(value)
    })
}

/** Forwards every step to the builder of each row, so a table reads like a single intent. */
function fanOut(builders: Builder[]): unknown {
  const self: Record<string, unknown> = {}
  const forward = (call: (b: Builder) => unknown) => {
    for (const b of builders) call(b)
    return self
  }
  for (const m of ['given', 'then', 'and', 'but'] as const) self[m] = (...args: unknown[]) => forward((b) => b[m](...args))
  self.when = Object.assign((...args: unknown[]) => forward((b) => b.when(...args)), {
    catching: (...args: unknown[]) => forward((b) => (b.when as unknown as { catching: (...a: unknown[]) => unknown }).catching(...args)),
  })
  return self
}

function makeEach(mode: Mode, concurrent: boolean) {
  return (rows: readonly unknown[]) =>
    (template: string, a?: IntentOptions | Body, b?: Body) => {
      if (!Array.isArray(rows) || !rows.length) throw new DeclarationError(`intent.each("${template}") needs a non-empty array of rows`)
      checkArgs(template, a, b)
      const options = typeof a === 'object' ? a : undefined
      const body = typeof a === 'function' ? a : b
      const seen = new Map<string, number>()
      const builders = rows.map((row, index) => {
        const start = isPlainObject(row) ? row : { value: row }
        const interpolate = interpolator(start, index)
        let hash = fnv1a(stableJson(row))
        const n = seen.get(hash) ?? 0
        seen.set(hash, n + 1)
        if (n > 0) hash += `#${n}`
        const def = declare(mode, concurrent, interpolate(template), options, ` [${hash}]`)
        def.start = start
        return new Builder(def, interpolate)
      })
      if (!body) return fanOut(builders)
      for (const builder of builders) builder.then(template, body)
    }
}

function make(mode: Mode, concurrent: boolean): IntentFn {
  const fn = (title: string, a?: IntentOptions | Body, b?: Body) => {
    checkArgs(title, a, b)
    const options = typeof a === 'object' ? a : undefined
    const body = typeof a === 'function' ? a : b
    const def = declare(mode, concurrent, title, options)
    const builder = new Builder(def)
    if (body) builder.then(title, body)
    else return builder
  }
  return Object.assign(fn, { each: makeEach(mode, concurrent) }) as unknown as IntentFn
}

export interface IntentApi extends IntentFn {
  only: IntentFn
  skip: IntentFn
  /** Runs alongside other concurrent intents in the same worker. */
  concurrent: IntentFn
  /** Placeholder for a behavior you intend to specify. */
  todo(title: string, options?: IntentOptions): void
}

export const intent: IntentApi = Object.assign(make('run', false), {
  only: make('only', false),
  skip: make('skip', false),
  concurrent: make('run', true),
  todo: (title: string, options?: IntentOptions) => void declare('todo', false, title, options),
})

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
      : typeof v === 'bigint'
        ? `${v}n`
        : v,
  ) ?? 'undefined'
}

export function fnv1a(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36).padStart(7, '0')
}

export function toMeta({ start: _start, ...def }: IntentDef): IntentMeta {
  return { ...def, steps: def.steps.map(({ kind, keyword, title, loc, group }) => ({ kind, keyword, title, ...(loc ? { loc } : {}), ...(group ? { group } : {}) })) }
}
