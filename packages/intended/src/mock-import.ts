import { createRequire, isBuiltin, Module, registerHooks } from 'node:module'
import { sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AUTOMOCK } from './automock.ts'
import { aliasFile, extensionCandidates, isFile } from './resolve.ts'
import { parseFrames, isUserFrame } from './stack.ts'

/**
 * Module mocks by generation (ADR 0006). `mockImport` loads the code under test with a query tag; the resolve hook
 * gives every project file imported from a tagged module the same tag, so the whole local graph loads fresh, and
 * serves the generation's mocks in place of the modules they replace.
 */

/** A module's replacement exports, or a function of the real module that returns them. */
export type ModuleMock = Record<string, unknown> | ((real: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>)

const TAG = 'intended-gen'
const MOCK_DIR = 'file:///intended-mock/'
const REAL = 'intended-real:'

/** Generation id → (module key → exports). Keys are file URLs without a query, `node:` built-ins, or bare specifiers. */
type Table = Map<string, Map<string, Record<string, unknown>>>
type CommonJsModule = Module & { load(file: string): void }
type CommonJsCache = NodeJS.Require['cache']
interface MockState {
  table: Table
  next: number
  commonjs: Map<string, CommonJsCache>
  commonjsExports: Map<string, unknown>
  commonjsFiles: Set<string>
  automaticCommonJs: Map<string, Set<string>>
}
// On globalThis, so hooks and mockImport from different package copies share one state.
const shared = globalThis as { [k: symbol]: MockState | undefined }
const KEY = Symbol.for('intended.moduleMocks')
const state = (shared[KEY] ??= {
  table: new Map(), next: 0, commonjs: new Map(), commonjsExports: new Map(),
  commonjsFiles: new Set(), automaticCommonJs: new Map(),
})

const withoutQuery = (url: string) => {
  const u = new URL(url)
  return `${u.protocol}//${u.host}${u.pathname}`
}
const builtinKey = (specifier: string) => (isBuiltin(specifier) ? (specifier.startsWith('node:') ? specifier : `node:${specifier}`) : undefined)
const isPath = (specifier: string) => /^(\.\.?\/|\/|file:)/.test(specifier)

/** Export aliases handle reserved words and names that are not JavaScript identifiers. */
function namespaceSource(read: string, keys: string[], commonjs = false): string {
  const names = keys.filter(name => name !== 'default')
  return [
    `const value = ${read}`,
    ...names.map((name, i) => `const e${i} = value[${JSON.stringify(name)}]; export { e${i} as ${JSON.stringify(name)} }`),
    `export default ${commonjs ? 'value' : "('default' in value ? value.default : value)"}`,
  ].join('\n')
}

// Node's generated require captures this cache. Swaps are synchronous and always restored.
const loader = Module as typeof Module & { _cache: CommonJsCache }
const ordinaryCache = createRequire(import.meta.url).cache
let loadingCommonJs = 0
function withCache<T>(cache: CommonJsCache, fn: () => T): T {
  const previous = loader._cache
  loader._cache = cache
  try { return fn() } finally { loader._cache = previous }
}

function commonJs(gen: string, file: string, parent?: Module): unknown {
  let cache = state.commonjs.get(gen)
  if (!cache) state.commonjs.set(gen, cache = Object.create(null) as CommonJsCache)
  const existing = cache[file]
  if (existing) {
    if (parent && !parent.children.includes(existing)) parent.children.push(existing)
    return existing.exports
  }
  const mod = new Module(file, parent) as CommonJsModule
  const require = createRequire(file)
  const mocks = state.table.get(gen)!
  const replacement = (key: string) => {
    const value = mocks.get(key)!
    if (state.automaticCommonJs.get(gen)?.has(key)) return value.default
    return Object.keys(value).length === 1 && 'default' in value ? value.default : value
  }
  mod.require = (specifier: string) => {
    const aliased = aliasFile(specifier)
    const bare = builtinKey(specifier) ?? (!aliased && !isPath(specifier) ? specifier : undefined)
    if (bare && mocks.has(bare)) return replacement(bare)
    const resolved = require.resolve(aliased ?? specifier)
    const key = builtinKey(resolved) ?? pathToFileURL(resolved).href
    if (mocks.has(key)) return replacement(key)
    if (isBuiltin(resolved) || resolved.includes(`${sep}node_modules${sep}`) || resolved.endsWith('.node')) {
      return withCache(ordinaryCache, () => require(aliased ?? specifier))
    }
    return commonJs(gen, resolved, mod)
  }
  // Cache before evaluation: cycles must receive this partially initialized exports object.
  cache[file] = mod
  try {
    loadingCommonJs++
    withCache(cache, () => mod.load(file))
    return mod.exports
  } catch (error) {
    delete cache[file]
    if (parent) parent.children = parent.children.filter(child => child !== mod)
    throw error
  } finally {
    loadingCommonJs--
  }
}

/** Registered once per worker, after the extension hooks, so resolution inside a generation uses them. */
export function registerModuleMocks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      // `intended-real:<parent>#<specifier>`: the real module, resolved as the parent would import it.
      if (specifier.startsWith(REAL)) {
        const at = specifier.indexOf('#')
        const resolved = nextResolve(specifier.slice(at + 1), { ...context, parentURL: decodeURIComponent(specifier.slice(REAL.length, at)) })
        if (resolved.format?.startsWith('commonjs')) state.commonjsFiles.add(withoutQuery(resolved.url))
        return resolved
      }
      const parent = context.parentURL?.startsWith('file:') ? new URL(context.parentURL) : undefined
      const gen = parent?.searchParams.get(TAG)
      const mocks = gen ? state.table.get(gen) : undefined
      if (!gen || !mocks) return nextResolve(specifier, context)
      // base64url, not percent-encoding: fileURLToPath (coverage, stacks) rejects an encoded `/` in a file URL.
      const mocked = (key: string) => ({ url: `${MOCK_DIR}${gen}/${Buffer.from(key).toString('base64url')}`, format: 'module', shortCircuit: true })
      const bare = builtinKey(specifier) ?? (isPath(specifier) ? undefined : specifier)
      if (bare && mocks.has(bare)) return mocked(bare)
      const resolved = nextResolve(specifier, context)
      if (!resolved.url.startsWith('file:')) return resolved
      const key = withoutQuery(resolved.url)
      if (mocks.has(key)) return mocked(key)
      // Packages stay shared; project files join the generation.
      if (key.includes('/node_modules/')) return resolved
      const url = new URL(resolved.url)
      url.searchParams.set(TAG, gen)
      return { ...resolved, url: url.href }
    },
    load(url, context, nextLoad) {
      if (!url.startsWith(MOCK_DIR)) {
        const result = nextLoad(url, context)
        if (url.startsWith('file:') && result.format?.startsWith('commonjs')) state.commonjsFiles.add(withoutQuery(url))
        if (url.startsWith('file:') && !url.includes('/node_modules/')) {
          if (loadingCommonJs && result.format?.startsWith('module')) {
            throw new Error(`mockImport: CommonJS cannot require a local ES module in a mock generation (${fileURLToPath(url)}); mock that dependency explicitly or use an ESM version of the code under test`)
          }
          const gen = new URL(url).searchParams.get(TAG)
          if (!loadingCommonJs && gen && result.format?.startsWith('commonjs')) {
            const file = fileURLToPath(url)
            const value = commonJs(gen, file)
            state.commonjsExports.set(url, value)
            const read = `globalThis[Symbol.for('intended.moduleMocks')].commonjsExports.get(${JSON.stringify(url)})`
            return {
              format: 'module', shortCircuit: true,
              source: `${namespaceSource(read, Object.keys(Object(value)), true)}\n//# sourceURL=file:///intended-commonjs/${gen}/${Buffer.from(file).toString('base64url')}`,
            }
          }
        }
        return result
      }
      const [gen, encoded] = url.slice(MOCK_DIR.length).split('/') as [string, string]
      const key = Buffer.from(encoded, 'base64url').toString()
      const exports = state.table.get(gen)?.get(key)
      if (!exports) throw new Error(`mockImport: generation ${gen} is gone`)
      const read = `globalThis[Symbol.for('intended.moduleMocks')].table.get(${JSON.stringify(gen)}).get(${JSON.stringify(key)})`
      const source = namespaceSource(read, Object.keys(exports))
      return { format: 'module', source, shortCircuit: true }
    },
  })
}

/** The file that called mockImport: the first stack frame outside Intended. */
function caller(): string {
  const frame = parseFrames(new Error().stack).find(isUserFrame)
  if (!frame) throw new Error('mockImport: could not tell which file called it')
  return pathToFileURL(frame.file).href
}

/** A project file named relative to `parent`, with the TypeScript fallbacks of resolveExtensions. */
function projectFile(specifier: string, parent: string): string {
  const url = new URL(specifier, parent)
  const path = fileURLToPath(url)
  const hit = isFile(path) ? path : extensionCandidates(path).find(isFile)
  if (!hit) throw new Error(`mockImport: cannot find '${specifier}' from ${fileURLToPath(parent)}`)
  return pathToFileURL(hit).href
}

/**
 * Imports `entry` (or several entries, sharing one copy of their dependencies) with `mocks` in place of the modules
 * they name, from a fresh copy of every project file it loads. Keys and entries resolve from the calling file, like
 * `import`. A function mock receives the real module, for partial mocks.
 */
export async function mockImport<T = any>(entry: string, mocks: Record<string, ModuleMock>): Promise<T>
export async function mockImport<T extends unknown[] = any[]>(entries: string[], mocks: Record<string, ModuleMock>): Promise<T>
export async function mockImport(entry: string | string[], mocks: Record<string, ModuleMock>): Promise<unknown> {
  const parent = caller()
  const table = new Map<string, Record<string, unknown>>()
  const automaticCommonJs = new Set<string>()
  for (const [specifier, mock] of Object.entries(mocks)) {
    const aliased = aliasFile(specifier)
    const key = builtinKey(specifier) ?? (aliased ? pathToFileURL(aliased).href : isPath(specifier) ? projectFile(specifier, parent) : specifier)
    const realSpecifier = `${REAL}${encodeURIComponent(parent)}#${specifier}`
    const real = typeof mock === 'function' ? ((await import(realSpecifier)) as Record<string, unknown>) : undefined
    const exports = typeof mock === 'function' ? await mock(real!) : mock
    if (!exports || typeof exports !== 'object') throw new TypeError(`mockImport: the mock for '${specifier}' must be an object of exports`)
    const automatic = Object.getOwnPropertyDescriptor(exports, AUTOMOCK)?.value
    if (automatic && 'default' in exports) {
      // CommonJS needs module.exports; ESM consumers still need the full named-export namespace.
      if (state.commonjsFiles.has(withoutQuery(import.meta.resolve(realSpecifier)))) automaticCommonJs.add(key)
    }
    table.set(key, exports)
  }
  const gen = String(++state.next)
  state.table.set(gen, table)
  state.automaticCommonJs.set(gen, automaticCommonJs)
  const load = (specifier: string) => {
    const aliased = aliasFile(specifier)
    if (!aliased && !isPath(specifier)) throw new TypeError(`mockImport: '${specifier}' is not a project file; import packages directly and mock them instead`)
    const url = new URL(aliased ? pathToFileURL(aliased).href : projectFile(specifier, parent))
    url.searchParams.set(TAG, gen)
    return import(url.href)
  }
  return Array.isArray(entry) ? Promise.all(entry.map(load)) : load(entry)
}
