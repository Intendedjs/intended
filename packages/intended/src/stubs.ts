// Captured at import: an intent may stub Object, Reflect or String themselves.
const { defineProperty, getOwnPropertyDescriptor, hasOwn } = Object
const { deleteProperty } = Reflect
const text = String

/** One intent's stubbed globals and environment variables, each remembering its value before the first stub. */
export class Stubs {
  #globals = new Map<PropertyKey, PropertyDescriptor | undefined>()
  #env = new Map<string, string | undefined>()

  global(key: PropertyKey, value: unknown): void {
    if (typeof key !== 'symbol') key = text(key)
    if (!this.#globals.has(key)) this.#globals.set(key, getOwnPropertyDescriptor(globalThis, key))
    defineProperty(globalThis, key, { value, writable: true, configurable: true, enumerable: true })
  }

  /** As vi.stubEnv: `undefined` deletes the variable; Vite's boolean PROD, DEV and SSR become '1' or ''. */
  env(key: string, value: string | boolean | undefined): void {
    if (!this.#env.has(key)) this.#env.set(key, hasOwn(process.env, key) ? process.env[key] : undefined)
    if (value === undefined) delete process.env[key]
    else process.env[key] = ['PROD', 'DEV', 'SSR'].includes(key) ? (value ? '1' : '') : text(value)
  }

  restoreGlobals(): void {
    for (const [key, original] of this.#globals) {
      if (original) defineProperty(globalThis, key, original)
      else deleteProperty(globalThis, key)
    }
    this.#globals.clear()
  }

  restoreEnv(): void {
    for (const [key, original] of this.#env) {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    }
    this.#env.clear()
  }

  restore(): void {
    try {
      this.restoreGlobals()
    } finally {
      this.restoreEnv()
    }
  }
}
