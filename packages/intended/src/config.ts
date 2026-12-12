import type { CoverageConfig } from './coverage.ts'
import { existsSync } from 'node:fs'
import { glob } from 'node:fs/promises'
import { basename, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Environment } from './env.ts'
import type { Isolation } from './events.ts'
import type { Redact } from './format.ts'
import { registerModuleDetection } from './resolve.ts'

export type Pool = 'threads' | 'processes'

/** Absolute paths of the files under `root` that match `include` and not `exclude`, never inside a `skipDirs` folder. Sorted. */
export async function findFiles(root: string, include: string[], exclude: string[], skipDirs: ReadonlySet<string>): Promise<string[]> {
  const skip = (p: unknown) => skipDirs.has(typeof p === 'string' ? basename(p) : (p as { name: string }).name)
  const collect = async (patterns: string[]) => {
    const out = new Set<string>()
    for await (const f of glob(patterns, { cwd: root, exclude: skip })) out.add(resolve(root, f))
    return out
  }
  const excluded = exclude.length ? await collect(exclude) : new Set<string>()
  return [...(await collect(include))].filter((f) => !excluded.has(f) && !relative(root, f).split(sep).some((part) => skipDirs.has(part))).sort()
}

export interface RunSettings {
  isolation: Isolation
  pool: Pool
  workers: number
  timeout: number
  retries: number
  /** Minimum fraction of passing attempts under --repeat; ignored without repeat. */
  passRate?: number
  /** Global concurrent attempt caps for named resources. */
  limits?: Record<string, number>
  maxConcurrency: number
  basePort: number
  /** Let relative imports omit .ts, use .js/.mjs for .ts/.mts, or name a folder with index.ts, like a bundler. Default: false. */
  resolveExtensions: boolean
  /** Transform enums and parameter properties with Node's experimental TypeScript transform. Default: false. */
  transformTypes?: boolean
  /** Browser globals, installed before test imports. DOM files have isolated workers. Default: node. */
  environment?: 'node' | 'jsdom' | 'happy-dom'
}

export interface Config extends Partial<RunSettings> {
  /** Globs relative to the root. Default: `**\/*.intent.{ts,mts,js,mjs,tsx,jsx}`. */
  include?: string[]
  exclude?: string[]
  /** Run-scoped environments, started by the coordinator before any worker runs. */
  environments?: Environment<string, unknown>[]
  /** Extra redaction for context snapshots. Return `'[redacted]'` to hide a value. */
  redact?: Redact
  /**
   * Import aliases, as tsconfig `paths` or a bundler alias: `{ '@/*': './src/*', '~env': './src/env.ts' }`. Targets are
   * relative to this config file; a `*` in the key carries over to the target. Aliased imports may omit the extension.
   */
  alias?: Record<string, string>
  /** Which source files `--coverage` reports. Files no intent loads are listed at 0%. */
  coverage?: CoverageConfig
  /** Settings applied when a tag is selected with `--tag`, for example `{ e2e: { timeout: 30_000, pool: 'processes' } }`. */
  projects?: Record<string, Partial<RunSettings>>
}

export const defineConfig = (config: Config): Config => config

const CONFIG_NAMES = ['intended.config.ts', 'intended.config.mts', 'intended.config.js', 'intended.config.mjs']

export function findConfig(root: string, explicit?: string): string | undefined {
  if (explicit) {
    const path = resolve(root, explicit)
    if (!existsSync(path)) throw new Error(`config file not found: ${explicit}`)
    return path
  }
  return CONFIG_NAMES.map((n) => resolve(root, n)).find((p) => existsSync(p))
}

export async function loadConfig(path: string | undefined): Promise<Config> {
  if (!path) return {}
  registerModuleDetection()
  const mod = (await import(pathToFileURL(path).href)) as { default?: Config }
  if (!mod.default || typeof mod.default !== 'object') throw new Error(`${path} must export a config object as default (use defineConfig)`)
  return mod.default
}
