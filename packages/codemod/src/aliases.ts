import { existsSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import ts from 'typescript'

/**
 * tsconfig (or jsconfig) `paths` in `dir` as Intended's `alias`, with targets relative to `dir`. TypeScript reads the
 * file, so comments and `extends` work. Only the first target of each key is kept: Intended has no fallback list.
 */
export function aliasesFromTsconfig(dir: string): Record<string, string> | undefined {
  const file = ['tsconfig.json', 'jsconfig.json'].map((name) => resolve(dir, name)).find((f) => existsSync(f))
  if (!file) return undefined
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile)
  if (error) return undefined
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, dir, undefined, file)
  if (!options.paths) return undefined
  const base = options.baseUrl ?? (options.pathsBasePath as string | undefined) ?? dir
  const alias: Record<string, string> = {}
  for (const [key, [target]] of Object.entries(options.paths)) {
    if (target === undefined) continue
    const path = relative(dir, resolve(base, target)).split('\\').join('/')
    alias[key] = path.startsWith('.') ? path : `./${path}`
  }
  return Object.keys(alias).length ? alias : undefined
}
