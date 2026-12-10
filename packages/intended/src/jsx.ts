import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createRequire, registerHooks, SourceMap } from 'node:module'
import { fileURLToPath } from 'node:url'
import type ts from 'typescript'

const require = createRequire(import.meta.url)
let compiler: typeof ts | undefined
const options = new Map<string, ts.CompilerOptions>()

/** Shared with coverage: the exact text and source map V8 executed for a JSX file. */
export const jsxSources = new Map<string, { source: string; map: SourceMap }>()

export function transformJsx(file: string, source: string): { source: string; map: SourceMap } {
  if (!compiler) {
    let entry: string
    try {
      entry = require.resolve('typescript')
    } catch (error) {
      throw new Error('Install typescript in your project to run JSX (pnpm add -D typescript)', { cause: error })
    }
    compiler = require(entry) as typeof ts
  }
  const t = compiler
  const dir = dirname(file)
  let settings = options.get(dir)
  if (!settings) {
    const config = t.findConfigFile(dir, t.sys.fileExists)
    settings = {}
    if (config) {
      const parsed = t.readConfigFile(config, t.sys.readFile)
      if (parsed.error) throw new Error(t.flattenDiagnosticMessageText(parsed.error.messageText, '\n'))
      const converted = t.parseJsonConfigFileContent(parsed.config, t.sys, dirname(config))
      const errors = converted.errors.filter(e => e.code !== 18003) // No input files does not invalidate JSX options.
      if (errors.length) throw new Error(errors.map(e => t.flattenDiagnosticMessageText(e.messageText, '\n')).join('\n'))
      settings = converted.options
    }
    options.set(dir, settings)
  }
  const result = t.transpileModule(source, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: {
      target: t.ScriptTarget.ESNext,
      module: t.ModuleKind.ESNext,
      jsx: t.JsxEmit.ReactJSX,
      jsxFactory: settings.jsxFactory,
      jsxFragmentFactory: settings.jsxFragmentFactory,
      jsxImportSource: settings.jsxImportSource,
      ...(settings.jsx === t.JsxEmit.React ? { jsx: t.JsxEmit.React } : {}),
      sourceMap: true,
      inlineSources: true,
    },
  })
  const errors = result.diagnostics?.filter(e => e.category === t.DiagnosticCategory.Error) ?? []
  if (errors.length) throw new SyntaxError(errors.map(e => {
    const at = e.file && e.start !== undefined ? e.file.getLineAndCharacterOfPosition(e.start) : undefined
    return `${file}${at ? `:${at.line + 1}:${at.character + 1}` : ''}: ${t.flattenDiagnosticMessageText(e.messageText, '\n')}`
  }).join('\n'))
  const payload = JSON.parse(result.sourceMapText!)
  const output = result.outputText.replace(/\/\/# sourceMappingURL=.*\n?$/, '')
  return { source: `${output}//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(payload)).toString('base64')}\n`, map: new SourceMap(payload) }
}

export function registerJsx() {
  registerHooks({
    load(url, context, nextLoad) {
      if (!url.startsWith('file:') || url.includes('/node_modules/') || !/\.[jt]sx$/.test(new URL(url).pathname)) return nextLoad(url, context)
      const file = fileURLToPath(url)
      const transformed = transformJsx(file, readFileSync(file, 'utf8'))
      jsxSources.set(file, transformed)
      process.setSourceMapsEnabled(true)
      return { format: 'module', source: transformed.source, shortCircuit: true }
    },
  })
}
