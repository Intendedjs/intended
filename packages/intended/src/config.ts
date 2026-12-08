import type { CoverageConfig } from './coverage.ts'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Environment } from './env.ts'
import type { Isolation } from './events.ts'
import type { Redact } from './format.ts'

export type Pool = 'threads' | 'processes'

export interface RunSettings {
  isolation: Isolation
  pool: Pool
  workers: number
  timeout: number
  retries: number
  maxConcurrency: number
  basePort: number
}

export interface Config extends Partial<RunSettings> {
  /** Globs relative to the root. Default: `**\/*.intent.{ts,mts,js,mjs}`. */
  include?: string[]
  exclude?: string[]
  /** Run-scoped environments, started by the coordinator before any worker runs. */
  environments?: Environment<string, unknown>[]
  /** Extra redaction for context snapshots. Return `'[redacted]'` to hide a value. */
  redact?: Redact
  /** Which source files `--coverage` reports. Files no intent loads are listed at 0%. */
  coverage?: CoverageConfig
  /** Settings applied when a tag is selected with `--tag`, for example `{ e2e: { timeout: 30_000, pool: 'processes' } }`. */
  projects?: Record<string, Partial<RunSettings>>
}

export const defineConfig = (config: Config): Config => config

export const CONFIG_NAMES = ['intended.config.ts', 'intended.config.mts', 'intended.config.js', 'intended.config.mjs']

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
  const mod = (await import(pathToFileURL(path).href)) as { default?: Config }
  if (!mod.default || typeof mod.default !== 'object') throw new Error(`${path} must export a config object as default (use defineConfig)`)
  return mod.default
}
