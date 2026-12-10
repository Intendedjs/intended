import { isBuiltin, registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
// On globalThis, so the hooks (registered by the worker) and mockImport (possibly from another copy of the package) share it.
const shared = globalThis as { [k: symbol]: { table: Table; next: number } | undefined }
const KEY = Symbol.for('intended.moduleMocks')
const state = (shared[KEY] ??= { table: new Map(), next: 0 })

const withoutQuery = (url: string) => {
  const u = new URL(url)
  return `${u.protocol}//${u.host}${u.pathname}`
}
const builtinKey = (specifier: string) => (isBuiltin(specifier) ? (specifier.startsWith('node:') ? specifier : `node:${specifier}`) : undefined)
const isPath = (specifier: string) => /^(\.\.?\/|\/|file:)/.test(specifier)

/** Registered once per worker, after the extension hooks, so resolution inside a generation uses them. */
export function registerModuleMocks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      // `intended-real:<parent>#<specifier>`: the real module, resolved as the parent would import it.
      if (specifier.startsWith(REAL)) {
        const at = specifier.indexOf('#')
        return nextResolve(specifier.slice(at + 1), { ...context, parentURL: decodeURIComponent(specifier.slice(REAL.length, at)) })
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
        // require() keeps one copy per file and does not pass the tag on, so CommonJS would silently stay real.
        if (result.format?.startsWith('commonjs') && url.startsWith('file:') && new URL(url).searchParams.has(TAG)) {
          throw new Error(`mockImport loads ES modules only; ${fileURLToPath(url)} is CommonJS, so its imports cannot be mocked`)
        }
        return result
      }
      const [gen, encoded] = url.slice(MOCK_DIR.length).split('/') as [string, string]
      const key = Buffer.from(encoded, 'base64url').toString()
      const exports = state.table.get(gen)?.get(key)
      if (!exports) throw new Error(`mockImport: generation ${gen} is gone`)
      const read = `globalThis[Symbol.for('intended.moduleMocks')].table.get(${JSON.stringify(gen)}).get(${JSON.stringify(key)})`
      const names = Object.keys(exports).filter((name) => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name))
      const source = [
        `const mock = ${read}`,
        ...names.map((name) => `export const ${name} = mock[${JSON.stringify(name)}]`),
        // Without a default, the default import is the whole mock, as CommonJS interop gives module.exports.
        `export default ('default' in mock ? mock.default : mock)`,
      ].join('\n')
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
  for (const [specifier, mock] of Object.entries(mocks)) {
    const aliased = aliasFile(specifier)
    const key = builtinKey(specifier) ?? (aliased ? pathToFileURL(aliased).href : isPath(specifier) ? projectFile(specifier, parent) : specifier)
    const real = typeof mock === 'function' ? ((await import(`${REAL}${encodeURIComponent(parent)}#${specifier}`)) as Record<string, unknown>) : undefined
    const exports = typeof mock === 'function' ? await mock(real!) : mock
    if (!exports || typeof exports !== 'object') throw new TypeError(`mockImport: the mock for '${specifier}' must be an object of exports`)
    table.set(key, exports)
  }
  const gen = String(++state.next)
  state.table.set(gen, table)
  const load = (specifier: string) => {
    const aliased = aliasFile(specifier)
    if (!aliased && !isPath(specifier)) throw new TypeError(`mockImport: '${specifier}' is not a project file; import packages directly and mock them instead`)
    const url = new URL(aliased ? pathToFileURL(aliased).href : projectFile(specifier, parent))
    url.searchParams.set(TAG, gen)
    return import(url.href)
  }
  return Array.isArray(entry) ? Promise.all(entry.map(load)) : load(entry)
}
