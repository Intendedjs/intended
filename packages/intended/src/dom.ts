import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export type DomEnvironment = 'jsdom' | 'happy-dom'

/** Installed before test imports; the worker belongs to just one DOM file or intent batch. */
export async function startDom(root: string, environment: DomEnvironment): Promise<() => Promise<void>> {
  const require = createRequire(join(root, 'package.json'))
  let entry: string
  try {
    entry = require.resolve(environment)
  } catch (error) {
    throw new Error(`Install ${environment} in your project to use environment: '${environment}' (pnpm add -D ${environment})`, { cause: error })
  }
  const mod = await import(pathToFileURL(entry).href)
  const window = environment === 'jsdom'
    ? new mod.JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true }).window
    : new mod.Window({ url: 'http://localhost/' })
  const methods = new Map<unknown, unknown>()
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const globals = globalThis as Record<string, unknown>
  // Node defines these too, but DOM APIs reject Node's instances (an event to dispatch, a listener's signal, a file
  // for an input). URL, crypto, fetch's Headers and WebSocket stay Node's: DOM code accepts them as they are.
  const replace = new Set(['window', 'self', 'document', 'navigator', 'Event', 'EventTarget', 'CustomEvent', 'MessageEvent', 'AbortController', 'AbortSignal', 'DOMException', 'Blob', 'File', 'FormData'])
  const keys = new Set<string>(replace)
  for (let obj = window; obj && obj !== Object.prototype; obj = Object.getPrototypeOf(obj)) {
    for (const key of Object.getOwnPropertyNames(obj)) keys.add(key)
  }
  try {
    for (const key of keys) {
      if (key in globals && !replace.has(key)) continue
      const previous = Object.getOwnPropertyDescriptor(globals, key)
      if (previous && !previous.configurable) continue
      // Reading accessors lazily avoids unsupported browser APIs during setup.
      Object.defineProperty(globals, key, {
        configurable: true,
        enumerable: true,
        get() {
          const value = window[key]
          if (typeof value !== 'function' || !/^[a-z]/.test(key)) return value
          // Window methods need their receiver; constructors keep their original identity.
          if (!methods.has(value)) methods.set(value, value.bind(window))
          return methods.get(value)
        },
        set: value => { window[key] = value },
      })
      saved.set(key, previous)
    }
  } catch (error) {
    await close()
    throw error
  }
  async function close() {
    try {
      if (environment === 'happy-dom') await window.happyDOM.close()
      else window.close()
    } finally {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globals, key, descriptor)
        else delete globals[key]
      }
    }
  }
  return close
}
