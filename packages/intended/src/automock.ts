import type { Mock } from 'node:test'

// Shared across package copies so the CommonJS adapter can preserve module.exports.
export const AUTOMOCK = Symbol.for('intended.automock')

export type Automocked<T> = T extends new (...args: infer A) => infer I
  ? Mock<new (...args: A) => Automocked<I>> & { [K in keyof T]: Automocked<T[K]> }
  : T extends (...args: any[]) => any
    ? Mock<T> & { [K in keyof T]: Automocked<T[K]> }
    : T extends object ? { [K in keyof T]: Automocked<T[K]> } : T

/** Fresh Node spies, without executing functions, constructors or accessors from the real module. */
export function automock<T>(value: T): Automocked<T> {
  const seen = new Map<object, unknown>()
  const clone = (value: unknown): unknown => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value
    if (seen.has(value)) return seen.get(value)
    const fn = typeof value === 'function'
    const copy = Array.isArray(value) ? [] : fn ? process.getBuiltinModule('node:test').mock.fn() : Object.create(null)
    seen.set(value, copy)
    // Automocked arrays are empty, as in Jest and Vitest.
    if (Array.isArray(value)) return copy
    const proto = Object.getPrototypeOf(value)
    Object.setPrototypeOf(copy, proto === null || proto === Object.prototype || proto === Function.prototype ? proto : clone(proto))
    for (const key of Reflect.ownKeys(value)) {
      // Node owns the spy context; every generated function has zero parameters.
      if (fn && (key === 'length' || key === 'mock')) continue
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!
      Object.defineProperty(copy, key, 'value' in descriptor
        ? { ...descriptor, value: clone(descriptor.value) }
        : { ...descriptor, get: clone(descriptor.get) as PropertyDescriptor['get'], set: clone(descriptor.set) as PropertyDescriptor['set'] })
    }
    return copy
  }
  const result = clone(value)
  if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
    Object.defineProperty(result, AUTOMOCK, { value: true })
  }
  return result as Automocked<T>
}
