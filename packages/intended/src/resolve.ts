import { readFileSync, statSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { findPackageJSON, registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compileFunction } from 'node:vm'

/** Match Node's CommonJS format, parsing ambiguous files without executing their side effects. */
export function isCommonJsEntry(file: string): boolean {
  if (/\.c[jt]s$/.test(file)) return true
  if (!/\.[jt]s$/.test(file)) return false
  const manifest = findPackageJSON(pathToFileURL(file))
  const type = manifest ? JSON.parse(readFileSync(manifest, 'utf8')).type : undefined
  if (type === 'module') return false
  // A TypeScript file is checked even under "type": "commonjs": with import/export it can only be ESM (see registerModuleDetection).
  if (type === 'commonjs' && !file.endsWith('.ts')) return true
  let source = readFileSync(file, 'utf8').replace(/^(?:\uFEFF)?#![^\r\n]*/, '')
  if (file.endsWith('.ts')) source = stripQuietly(source, 'transform')
  try {
    compileFunction(source, ['exports', 'require', 'module', '__filename', '__dirname'])
    return true
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return false
  }
}

let detecting = false
/**
 * Loads a project `.ts` file that uses import/export as ESM even when its package.json says "type": "commonjs", the
 * decision Node itself makes when the type is not set. `npm init -y` writes that type, so without this a new project's
 * config and first intent fail with "Cannot use import statement outside a module". Files that parse as CommonJS, and
 * everything else, load unchanged.
 */
export function registerModuleDetection() {
  if (detecting) return
  detecting = true
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context)
      if (result.format !== 'commonjs-typescript' || !url.startsWith('file:') || url.includes('/node_modules/')) return result
      const file = fileURLToPath(url)
      if (!file.endsWith('.ts') || isCommonJsEntry(file)) return result
      return { format: 'module-typescript', source: result.source ?? readFileSync(file) }
    },
  })
}

/** TypeScript fallbacks, in resolution order, after Node's normal resolution fails. */
export function extensionCandidates(base: string): string[] {
  return [
    ...(base.endsWith('.js') ? [base.slice(0, -3) + '.ts', base.slice(0, -3) + '.tsx'] : []),
    ...(base.endsWith('.jsx') ? [base.slice(0, -4) + '.tsx'] : []),
    ...(base.endsWith('.mjs') ? [base.slice(0, -4) + '.mts'] : []),
    `${base}.ts`,
    `${base}.mts`,
    `${base}.tsx`,
    `${base}.jsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.jsx`,
  ]
}

export const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false

/** `alias` from the config with its targets made absolute. On globalThis so mockImport from any copy of the package sees it. */
const aliases = globalThis as { [k: symbol]: [string, string][] | undefined }
const ALIASES = Symbol.for('intended.alias')

/** The file an aliased specifier names, or undefined if no alias matches. Throws when an alias matches but no file exists. */
export function aliasFile(specifier: string): string | undefined {
  // As in tsconfig paths: an exact key first, then the wildcard key with the longest prefix.
  let best: { target: string; star: string; prefix: number } | undefined
  for (const [key, target] of aliases[ALIASES] ?? []) {
    const star = key.indexOf('*')
    if (star < 0) {
      if (key === specifier) { best = { target, star: '', prefix: Infinity }; break }
      continue
    }
    const [head, tail] = [key.slice(0, star), key.slice(star + 1)]
    if (specifier.length >= head.length + tail.length && specifier.startsWith(head) && specifier.endsWith(tail) && head.length > (best?.prefix ?? -1)) {
      best = { target, star: specifier.slice(head.length, specifier.length - tail.length), prefix: head.length }
    }
  }
  if (!best) return undefined
  const path = best.target.replace('*', best.star)
  const hit = [path, ...extensionCandidates(path), `${path}.js`, `${path}.mjs`, `${path}/index.js`].find(isFile)
  if (!hit) throw Object.assign(new Error(`Cannot find '${specifier}': its alias points at ${path}, which does not exist`), { code: 'ERR_MODULE_NOT_FOUND' })
  return hit
}

/** Resolves `alias` keys (`'@/*': './src/*'`, `'~env': './src/env.ts'`) to files relative to `base`, like tsconfig paths. */
export function registerAliases(alias: Record<string, string> | undefined, base: string) {
  const entries = Object.entries(alias ?? {})
  if (!entries.length) return
  aliases[ALIASES] = entries.map(([key, target]) => [key, resolvePath(base, target)])
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const file = aliasFile(specifier)
      return nextResolve(file === undefined ? specifier : pathToFileURL(file).href, context)
    },
  })
}

export function registerExtensionResolution(enabled: boolean) {
  // With resolution off, observe failures only so the hint retains the exact (possibly transitive) specifier.
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        if (!(err instanceof Error)) throw err
        const code = (err as NodeJS.ErrnoException).code
        if (!['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT'].includes(code ?? '') || !context.parentURL?.startsWith('file:') || !/^(\.\.?\/|\/|file:)/.test(specifier)) throw err
        const url = new URL(specifier, context.parentURL)
        const hit = extensionCandidates(fileURLToPath(url)).find(isFile)
        if (hit) {
          if (enabled) {
            const candidate = pathToFileURL(hit)
            candidate.search = url.search
            candidate.hash = url.hash
            return nextResolve(candidate.href, context)
          }
          if (code === 'ERR_MODULE_NOT_FOUND' && /^\.\.?\//.test(specifier)) {
            err.message += `\nSet resolveExtensions: true in intended.config.ts to import '${specifier}' without its extension.`
          }
        }
        throw err
      }
    },
  })
}

/** Node's type stripper, without its once-per-process ExperimentalWarning. Throws on syntax it cannot strip. */
export function stripQuietly(source: string, mode: 'strip' | 'transform' = 'strip'): string {
  // ponytail: stripTypeScriptTypes is still flagged experimental; mute only around the call.
  const emit = process.emitWarning
  process.emitWarning = () => {}
  try {
    return stripTypeScriptTypes(source, { mode })
  } finally {
    process.emitWarning = emit
  }
}

// An import with a named list: `import a, { b, c as d } from '…'`, across lines. The clause has no quotes or semicolons.
const NAMED_IMPORT = /^([ \t]*import\s+)(?!type[\s{])([\w$]+\s*,\s*)?\{([^}'";]*)\}(\s*from\s*['"][^'"]+['"])/gm

/**
 * tsc, esbuild and ts-jest drop imported names a file uses only as types; Node keeps them, so an import of a
 * type-only export fails to link. A name is type-only when it is gone from the type-stripped code (outside the
 * imports themselves, strings and comments): it gets `type`, or the whole import becomes `import type` when nothing
 * in it is a value. A name that also appears as a property key counts as used, which keeps Node's behavior.
 */
export function elideTypeImports(source: string): string {
  if (source.search(NAMED_IMPORT) < 0) return source
  let code: string
  try {
    code = stripQuietly(source, 'transform').replace(NAMED_IMPORT, '')
  } catch {
    return source
  }
  code = codeOnly(code)
  const used = (name: string) => new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}(?![\\w$])`).test(code)
  return source.replace(NAMED_IMPORT, (all, head: string, first: string | undefined, list: string, from: string) => {
    const specs = list.split(',')
    let types = 0
    const marked = specs.map((spec) => {
      const m = /^(\s*)(type\s+)?([\w$]+)(\s+as\s+([\w$]+))?(\s*)$/.exec(spec)
      if (!m) return spec
      if (m[2]) return types++, spec
      if (used(m[5] ?? m[3]!)) return spec
      types++
      return `${m[1]}type ${spec.slice(m[1]!.length)}`
    })
    const names = specs.filter((spec) => spec.trim()).length
    if (!types) return all
    if (types === names && !first) return `${head}type {${specs.map((spec) => spec.replace(/^(\s*)type\s+/, '$1')).join(',')}}${from}`
    return `${head}${first ?? ''}{${marked.join(',')}}${from}`
  })
}

/**
 * JavaScript with the text of strings, comments and regular expressions blanked, keeping `${…}` code in templates.
 * A `/` starts a regular expression after an operator, an opening bracket or a keyword, as in other tokenizers;
 * a wrong guess can only hide code up to the end of that line.
 */
export function codeOnly(js: string): string {
  const out = js.split('')
  const blank = (from: number, to: number) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ' }
  const braces: number[] = [] // brace depth at each open `${`
  let depth = 0
  let i = 0
  const template = () => { // from after a backtick or `}`, to the closing backtick or the next `${`
    const start = i
    while (i < js.length && js[i] !== '`' && !(js[i] === '$' && js[i + 1] === '{')) i += js[i] === '\\' ? 2 : 1
    blank(start, i)
    if (js[i] === '$') { braces.push(depth); i += 2 } else i++
  }
  while (i < js.length) {
    const c = js[i]!
    if (c === '"' || c === "'") {
      const start = i++
      while (i < js.length && js[i] !== c && js[i] !== '\n') i += js[i] === '\\' ? 2 : 1
      blank(start + 1, i++)
    } else if (c === '`') { i++; template() }
    else if (c === '/' && js[i + 1] === '/') { const start = i; while (i < js.length && js[i] !== '\n') i++; blank(start, i) }
    else if (c === '/' && js[i + 1] === '*') { const end = js.indexOf('*/', i + 2); const stop = end < 0 ? js.length : end + 2; blank(i, stop); i = stop }
    else if (c === '/' && regexAllowed(js, i)) {
      const start = i++
      let inClass = false
      while (i < js.length && js[i] !== '\n' && (inClass || js[i] !== '/')) { if (js[i] === '[') inClass = true; else if (js[i] === ']') inClass = false; i += js[i] === '\\' ? 2 : 1 }
      blank(start + 1, i++)
    } else if (c === '{') { depth++; i++ }
    else if (c === '}') {
      if (braces.length && braces.at(-1) === depth) { braces.pop(); i++; template() } else { depth--; i++ }
    } else i++
  }
  return out.join('')
}

const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await'])
function regexAllowed(js: string, at: number): boolean {
  let j = at - 1
  while (j >= 0 && /\s/.test(js[j]!)) j--
  if (j < 0) return true
  if (/[(,=:[!&|?{};+\-*%<>~^]/.test(js[j]!)) return true
  const word = /[\w$]+$/.exec(js.slice(Math.max(0, j - 10), j + 1))?.[0]
  return !!word && REGEX_KEYWORDS.has(word)
}

/** With transformTypes, the project's TypeScript files drop imports used only as types before Node strips them. */
export function registerTypeImportElision() {
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context)
      if (!url.startsWith('file:') || url.includes('/node_modules/') || !/\.[cm]?tsx?$/.test(new URL(url).pathname) || result.source == null) return result
      const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source as Uint8Array).toString('utf8')
      const elided = elideTypeImports(source)
      return elided === source ? result : { ...result, source: elided }
    },
  })
}
