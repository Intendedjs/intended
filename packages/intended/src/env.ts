import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Step, Tools } from './dsl.ts'

export type Scope = 'run' | 'worker' | 'intent'

export interface SetupInfo {
  root: string
  /** Absent for `run` scope, which is set up by the coordinator. */
  worker?: { index: number; port: number }
  /** Only for `intent` scope. */
  t?: Tools
}

export interface EnvironmentDef<H> {
  scope: Scope
  setup(info: SetupInfo): H | Promise<H>
  teardown?(handle: H): unknown
}

export interface Environment<N extends string, H> extends Step<{}, Promise<{ [K in N]: H }>> {
  readonly name: N
  readonly def: EnvironmentDef<H>
}

interface Runtime {
  root: string
  worker?: { index: number; port: number }
  runHandles: Record<string, unknown>
  workerEnvs: Map<string, Promise<unknown>>
  teardowns: Array<() => unknown>
}

const KEY = Symbol.for('intended.runtime')
const g = globalThis as { [KEY]?: Runtime }
export const runtime: Runtime = (g[KEY] ??= { root: process.cwd(), runHandles: {}, workerEnvs: new Map(), teardowns: [] })

/**
 * A service with a lifetime: a dev server, a database, a browser.
 * Use it as a step, `.given(devServer)`, to get `{ devServer: handle }` in the context.
 * `run` scope must also be listed in `config.environments`, and its handle must be structured-clone-safe.
 */
export function defineEnvironment<const N extends string, H>(name: N, def: EnvironmentDef<H>): Environment<N, H> {
  const wrap = (h: unknown) => ({ [name]: h }) as { [K in N]: H }
  return {
    name,
    def,
    title: `the ${name} environment`,
    async run(_ctx, t) {
      if (def.scope === 'intent') {
        const handle = await def.setup({ root: runtime.root, worker: t.worker, t })
        if (def.teardown) t.cleanup(() => def.teardown!(handle))
        return wrap(handle)
      }
      if (def.scope === 'worker') {
        let pending = runtime.workerEnvs.get(name)
        if (!pending) {
          pending = Promise.resolve(def.setup({ root: runtime.root, ...(runtime.worker ? { worker: runtime.worker } : {}) }))
          runtime.workerEnvs.set(name, pending)
          pending.then((h) => def.teardown && runtime.teardowns.push(() => def.teardown!(h as H)), () => {})
        }
        return wrap(await pending)
      }
      if (!(name in runtime.runHandles))
        throw new Error(`environment "${name}" has scope "run" but is not listed in config.environments, so it was never started`)
      return wrap(runtime.runHandles[name])
    },
  }
}

/** Worker shutdown: tear down worker-scoped environments in reverse order. */
export async function teardownWorkerEnvironments(): Promise<void> {
  for (const fn of runtime.teardowns.reverse()) {
    try {
      await fn()
    } catch (err) {
      process.stderr.write(`intended: worker environment teardown failed: ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }
  runtime.teardowns.length = 0
  runtime.workerEnvs.clear()
}

/**
 * Absolute path for an artifact of the running intent attempt, under `.intended/artifacts/`.
 * The directory is created. Pair with `t.attach(name, path)`.
 */
export function artifactPath(t: Pick<Tools, 'id' | 'attempt'>, file: string): string {
  const dir = join(runtime.root, '.intended', 'artifacts', t.id.replace(/[^\w.-]+/g, '_').slice(0, 120), `attempt-${t.attempt}`)
  mkdirSync(dir, { recursive: true })
  return join(dir, file)
}
