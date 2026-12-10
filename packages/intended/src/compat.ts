import type { Mock, MockTracker } from 'node:test'
import { format } from 'node:util'

/**
 * Jest and Vitest mock semantics over Node mocks, for suites converted by `@intendedjs/codemod`: `mockReset` and
 * `mockRestore` (which differ between the two), `mock.results` / `instances` / `contexts`, queued once
 * implementations, the bulk `clearAllMocks` / `resetAllMocks` / `restoreAllMocks`, and `.each` titles. New tests can use `t.mock`
 * directly. The codemod creates one registry per converted file.
 */

type Kind = 'vi' | 'jest'
type Fn = (...args: any[]) => any
type Result = { type: 'incomplete' | 'return' | 'throw'; value: unknown }
export type MockMetadata = { results: Result[]; instances: unknown[]; contexts: unknown[] }
type Record_ = {
  kind: Kind
  shared: boolean
  readonly metadata: MockMetadata
  clear(): void
  reset(): void
  restore(): void
  restoreMethod(): void
  cleanup(): void
}

export interface MockRegistry {
  /** `vi.fn(impl)` / `jest.fn(impl)`. `cleanup` is the intent's, or undefined for a spy shared across intents. */
  fn<F extends Fn = Fn>(tracker: MockTracker, kind: Kind, cleanup: ((fn: () => void) => void) | undefined, initial?: F, implementation?: Function): Mock<F>
  /** `spyOn(object, key, impl?)`: own, inherited and symbol-keyed methods; restore puts the original descriptor back. */
  method(tracker: MockTracker, kind: Kind, cleanup: ((fn: () => void) => void) | undefined, object: any, key: PropertyKey, implementation?: Function): Mock<Fn>
  /** Registers spies already inside `value` (an automocked module), so bulk resets reach them. */
  adopt<T>(value: T, kind: Kind): T
  metadata<K extends keyof MockMetadata>(spy: Function, key: K): MockMetadata[K]
  /** `spy.mockReset()`, or `spy.mockRestore()` with `restore`. */
  reset(spy: Function, restore: boolean): void
  /** `clearAllMocks` / `resetAllMocks` / `restoreAllMocks` for one framework's spies. */
  all(kind: Kind, action: 'reset' | 'clear' | 'restoreMethod'): void
  /** Starts an intent: shared spies return to their initial state when it ends. */
  begin(t: { cleanup(fn: () => void): void }): void
  /** A cleanup for the intent `t` started with `begin`. */
  onCleanup(t: object, cleanup: () => void): void
}

export function createMockRegistry(): MockRegistry {
  const intentCleanups = new WeakMap<object, Array<() => void>>()
  const records = new Map<Function, Record_>()

  const make = <F extends Fn>(kind: Kind, shared: boolean, initial: F, implementation: Function, create: (invoke: F) => Mock<F>, cleanup: ((fn: () => void) => void) | undefined, restoreMethod: (() => void) | undefined): Mock<F> => {
    let current = implementation
    let once: Function[] = []
    let metadata: MockMetadata = { results: [], instances: [], contexts: [] }
    // Jest records `this` for constructor calls; Vitest records the constructed instance.
    const invoke = function (this: unknown, ...args: any[]) {
      const fn = once.shift() ?? current
      const state = metadata
      const index = state.results.length
      const result: Result = { type: 'incomplete', value: undefined }
      const constructing = new.target && kind !== 'jest'
      state.results.push(result)
      state.instances.push(constructing ? undefined : this)
      state.contexts.push(constructing ? undefined : this)
      try {
        const value = constructing ? Reflect.construct(fn, args, new.target) : Reflect.apply(fn, this, args)
        result.type = 'return'
        result.value = value
        if (constructing) {
          state.instances[index] = value
          state.contexts[index] = value
        }
        return value
      } catch (error) {
        result.type = 'throw'
        result.value = error
        throw error
      }
    } as unknown as F
    const spy = create(invoke)
    const context = spy.mock
    const setImplementation = context.mockImplementation.bind(context)
    setImplementation(invoke)
    const resetCalls = context.resetCalls.bind(context)
    const clear = () => {
      resetCalls()
      metadata = { results: [], instances: [], contexts: [] }
    }
    context.resetCalls = clear
    context.mockImplementation = (fn) => { current = fn }
    context.mockImplementationOnce = (fn) => { once.push(fn) }
    // Vitest's reset goes back to the original implementation; Jest's to one that returns undefined.
    const reset = () => {
      once = []
      current = kind === 'vi' ? initial : function () {}
      clear()
    }
    const record: Record_ = {
      kind,
      shared,
      clear,
      reset,
      get metadata() { return metadata },
      restore: () => { reset(); restoreMethod?.() },
      restoreMethod: () => { restoreMethod?.() },
      cleanup: () => {
        once = []
        current = initial
        context.restore()
        setImplementation(invoke)
        restoreMethod?.()
      },
    }
    records.set(spy, record)
    cleanup?.(() => {
      record.cleanup()
      records.delete(spy)
    })
    return spy
  }

  return {
    fn(tracker, kind, cleanup, initial, implementation) {
      const original = (initial ?? function () {}) as Fn
      return make(kind, !cleanup, original, implementation ?? original, (invoke) => tracker.fn(Object.hasOwn(original, 'prototype') ? original : invoke, invoke), cleanup, undefined) as Mock<any>
    },
    method(tracker, kind, cleanup, object, key, implementation) {
      if (records.has(object[key])) return object[key]
      const own = Object.getOwnPropertyDescriptor(object, key)
      let descriptor = own
      for (let prototype = Object.getPrototypeOf(object); !descriptor && prototype; prototype = Object.getPrototypeOf(prototype)) descriptor = Object.getOwnPropertyDescriptor(prototype, key)
      if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'function') throw new TypeError('spyOn requires a method; accessor spies need manual conversion')
      const original = descriptor.value as Fn
      const restore = () => {
        if (own) Object.defineProperty(object, key, own)
        else Reflect.deleteProperty(object, key)
      }
      return make(kind, !cleanup, original, implementation ?? original, (invoke) => {
        const spy = tracker.fn(Object.hasOwn(original, 'prototype') ? original : invoke, invoke)
        Object.defineProperty(object, key, { ...descriptor, value: spy })
        return spy
      }, cleanup, restore)
    },
    adopt(value, kind) {
      const seen = new Set<unknown>()
      const visit = (value: any) => {
        if (value === null || !['object', 'function'].includes(typeof value) || seen.has(value)) return
        seen.add(value)
        if (typeof value === 'function' && value.mock && typeof value.mock.mockImplementation === 'function' && !records.has(value)) {
          make(kind, true, function () {}, function () {}, () => value, undefined, undefined)
        }
        for (const key of Reflect.ownKeys(value)) {
          if (key === 'mock') continue
          const descriptor = Object.getOwnPropertyDescriptor(value, key)!
          if ('value' in descriptor) visit(descriptor.value)
          else {
            visit(descriptor.get)
            visit(descriptor.set)
          }
        }
        const prototype = Object.getPrototypeOf(value)
        if (prototype !== Object.prototype && prototype !== Function.prototype) visit(prototype)
      }
      visit(value)
      return value
    },
    metadata(spy, key) {
      const record = records.get(spy)
      if (!record) throw new Error('mock metadata requires a converted spy')
      return record.metadata[key]
    },
    reset(spy, restore) {
      const record = records.get(spy)
      if (!record) throw new Error('mock reset requires a converted spy')
      if (restore) record.restore()
      else record.reset()
    },
    all(kind, action) {
      for (const record of records.values()) if (record.kind === kind) record[action]()
    },
    begin(t) {
      const cleanups: Array<() => void> = []
      intentCleanups.set(t, cleanups)
      t.cleanup(() => {
        intentCleanups.delete(t)
        const errors: unknown[] = []
        for (const cleanup of cleanups.reverse()) {
          try { cleanup() } catch (error) { errors.push(error) }
        }
        for (const record of records.values()) {
          if (record.shared) {
            try { record.cleanup() } catch (error) { errors.push(error) }
          }
        }
        if (errors.length) throw new AggregateError(errors, 'mock cleanup failed')
      })
    },
    onCleanup(t, cleanup) {
      const cleanups = intentCleanups.get(t)
      if (!cleanups) throw new Error('mock cleanup requires an active intent')
      cleanups.push(cleanup)
    },
  }
}

/**
 * A `describe.each` / `test.each` row's title, as Vitest and Jest format it: printf placeholders (`%s`, `%d`, `%o`...,
 * through `util.format`) take the row's arguments in order, `%#` / `$#` the row index, `%$` the index + 1, and `$name.path`
 * a property of the first argument (left as written when absent). Tagged tables (`tagged`) use only the `$` forms.
 * `number` appends ` [index]` unless the title already shows the index, since Intended ids come from titles.
 */
export function eachTitle(title: string, args: readonly unknown[], index = 0, options: { tagged?: boolean; number?: boolean } = {}): string {
  const pattern = options.tagged ? /\$#|\$([A-Za-z_]\w*(?:\.\w+)*)/g : /%[sdifjoOpc#$%]|\$#|\$([A-Za-z_]\w*(?:\.\w+)*)/g
  let position = 0
  const value = title.replace(pattern, (token, path: string | undefined) => {
    if (path) {
      let value: any = args[0]
      if (value == null || !Object.hasOwn(Object(value), path.split('.')[0]!)) return token
      for (const key of path.split('.')) value = value?.[key]
      return format('%s', value)
    }
    if (token === '%#' || token === '$#') return String(index)
    if (token === '%$') return String(index + 1)
    if (token === '%%') return '%'
    if (token === '%c') return ''
    return format(token === '%p' ? '%O' : token, args[position++])
  })
  const shown = options.tagged ? /\$#/.test(title) : /%#|%\$|\$#/.test(title.replace(/%%/g, ''))
  return options.number && !shown ? `${value} [${index}]` : value
}
