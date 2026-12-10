/** A Node spy still owns call records; these helpers own resettable implementations and once calls. */
export function resetHelpers(name: string, typed: boolean): string {
  const type = (text: string) => typed ? `: ${text}` : ''
  // shortcut: bulk reset covers this converted file; use a shared registry when cross-file mock factories need it.
  return `const ${name} = (() => {
  const intentCleanups = new WeakMap${typed ? '<object, Array<() => void>>' : ''}()
  const records = new Map${typed ? '<Function, { kind: string; shared: boolean; clear(): void; reset(): void; restore(): void; restoreMethod(): void; cleanup(): void }>' : ''}()
  const make = ${typed ? '<F extends Function,>' : ''}(kind${type('string')}, shared${type('boolean')}, initial${type(typed ? 'F' : '')}, implementation${type('Function')}, create${type('(invoke: F) => import(\'node:test\').Mock<F>')}, cleanup${type('((fn: () => void) => void) | undefined')}, restoreMethod${type('(() => void) | undefined')}) => {
    let current = implementation
    let once${type('Function[]')} = []
    const invoke = function (${typed ? 'this: unknown, ' : ''}...args${type('any[]')}) {
      const fn = once.shift() ?? current
      return new.target ? Reflect.construct(fn, args, new.target) : Reflect.apply(fn, this, args)
    }
    const spy = create(invoke${typed ? ' as unknown as F' : ''})
    const context = spy.mock
    const setImplementation = context.mockImplementation.bind(context)
    setImplementation(invoke${typed ? ' as unknown as F' : ''})
    const clear = () => context.resetCalls()
    context.mockImplementation = fn => { current = fn }
    context.mockImplementationOnce = fn => { once.push(fn) }
    const reset = () => { once = []; current = kind === 'vi' ? initial : function () {}; clear() }
    const record = {
      kind, shared, clear, reset,
      restore: () => { reset(); restoreMethod?.() },
      restoreMethod: () => { restoreMethod?.() },
      cleanup: () => { once = []; current = initial; context.restore(); setImplementation(invoke${typed ? ' as unknown as F' : ''}); restoreMethod?.() },
    }
    records.set(spy, record)
    cleanup?.(() => { record.cleanup(); records.delete(spy) })
    return spy
  }
  return {
    fn${typed ? '<F extends Function = (...args: any[]) => any>' : ''}(tracker${type("import('node:test').MockTracker")}, kind${type('string')}, cleanup${type('((fn: () => void) => void) | undefined')}, initial${typed ? '?: F' : ''}, implementation${typed ? '?: Function' : ''}) {
      const original = (initial ?? function () {})${typed ? ' as F' : ''}
      return make(kind, !cleanup, original, implementation ?? original, invoke => tracker.fn(original, invoke), cleanup, undefined)
    },
    method(tracker${type("import('node:test').MockTracker")}, kind${type('string')}, cleanup${type('((fn: () => void) => void) | undefined')}, object${type('any')}, key${type('PropertyKey')}, implementation${typed ? '?: Function' : ''}) {
      if (records.has(object[key])) return object[key]
      const own = Object.getOwnPropertyDescriptor(object, key)
      let descriptor = own
      for (let prototype = Object.getPrototypeOf(object); !descriptor && prototype; prototype = Object.getPrototypeOf(prototype)) descriptor = Object.getOwnPropertyDescriptor(prototype, key)
      if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'function') throw new TypeError('spyOn requires a method; accessor spies need manual conversion')
      const original = descriptor.value
      const restore = () => { if (own) Object.defineProperty(object, key, own); else Reflect.deleteProperty(object, key) }
      return make(kind, !cleanup, original, implementation ?? original, invoke => {
        const spy = tracker.fn(original, invoke)
        Object.defineProperty(object, key, { ...descriptor, value: spy })
        return spy
      }, cleanup, restore)
    },
    adopt${typed ? '<T>' : ''}(value${type('T')}) {
      const seen = new Set${typed ? '<object>' : ''}()
      const visit = (value${type('any')}) => {
        if (value === null || !['object', 'function'].includes(typeof value) || seen.has(value)) return
        seen.add(value)
        if (typeof value === 'function' && value.mock && typeof value.mock.mockImplementation === 'function' && !records.has(value)) make('auto', true, function () {}, function () {}, () => value, undefined, undefined)
        for (const key of Reflect.ownKeys(value)) {
          if (key === 'mock') continue
          const descriptor = Object.getOwnPropertyDescriptor(value, key)${typed ? '!' : ''}
          if ('value' in descriptor) visit(descriptor.value)
          else { visit(descriptor.get); visit(descriptor.set) }
        }
        const prototype = Object.getPrototypeOf(value)
        if (prototype !== Object.prototype && prototype !== Function.prototype) visit(prototype)
      }
      visit(value)
      return value
    },
    reset(spy${type('Function')}, restore${type('boolean')}) {
      const record = records.get(spy)
      if (!record) throw new Error('mock reset requires a converted spy')
      if (restore) record.restore()
      else record.reset()
    },
    all(kind${type('string')}, action${type("'reset' | 'clear' | 'restoreMethod'")}) {
      for (const record of records.values()) if (record.kind === kind || record.kind === 'auto') record[action]()
    },
    begin(t${type('{ cleanup(fn: () => void): void }')}) {
      const cleanups${type('Array<() => void>')} = []
      intentCleanups.set(t, cleanups)
      t.cleanup(() => {
        intentCleanups.delete(t)
        const errors${type('unknown[]')} = []
        for (const cleanup of cleanups.reverse()) { try { cleanup() } catch (error) { errors.push(error) } }
        for (const record of records.values()) if (record.shared) { try { record.cleanup() } catch (error) { errors.push(error) } }
        if (errors.length) throw new AggregateError(errors, 'mock cleanup failed')
      })
    },
    onCleanup(t${type('object')}, cleanup${type('() => void')}) {
      const cleanups = intentCleanups.get(t)
      if (!cleanups) throw new Error('mock cleanup requires an active intent')
      cleanups.push(cleanup)
    },
  }
})()`
}
