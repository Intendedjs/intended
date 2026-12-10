import { fork, type ChildProcess } from 'node:child_process'
import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { Pool } from './config.ts'
import type { FromWorker, InitMessage, ToWorker } from './worker.ts'

// Same extension as this module: .ts when running from source, .js from dist.
const WORKER_FILE = fileURLToPath(new URL(`./worker${extname(fileURLToPath(import.meta.url))}`, import.meta.url))

/**
 * A thread inherits the parent's Node flags only when given no `execArgv`. Passed explicitly, Node rejects process-wide
 * ones (`--max-old-space-size`, `--expose-gc`, ...), so extra flags go with the parent's when allowed, else alone.
 */
function threadWorker(extra: string[]): Worker {
  if (!extra.length) return new Worker(WORKER_FILE)
  try {
    return new Worker(WORKER_FILE, { execArgv: [...process.execArgv, ...extra] })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_WORKER_INVALID_EXEC_ARGV') throw error
    return new Worker(WORKER_FILE, { execArgv: extra })
  }
}

/** One worker, thread or process, behind a single message interface. */
export class WorkerHandle {
  readonly index: number
  private readonly impl: Worker | ChildProcess
  private listeners = new Set<(msg: FromWorker) => void>()
  private exitListeners = new Set<(code: number | null) => void>()
  private exited = false
  /** Set when we kill it on purpose, so the exit is not reported as a crash. */
  expectedExit = false

  constructor(kind: Pool, index: number, execArgv: string[] = []) {
    this.index = index
    this.impl =
      kind === 'threads'
        ? threadWorker(execArgv)
        : fork(WORKER_FILE, [], { execArgv: [...process.execArgv, ...execArgv], serialization: 'advanced', stdio: ['ignore', 2, 2, 'ipc'] }) // raw child stdout goes to stderr so it can never corrupt a protocol on stdout (ndjson, MCP)
    this.impl.on('message', (msg: FromWorker) => this.listeners.forEach((l) => l(msg)))
    this.impl.on('error', () => {}) // surfaced through 'exit'
    this.impl.on('exit', (code: number | null) => {
      this.exited = true
      this.exitListeners.forEach((l) => l(code))
    })
  }

  get alive() {
    return !this.exited
  }

  send(msg: ToWorker) {
    if (this.exited) return
    if (this.impl instanceof Worker) this.impl.postMessage(msg)
    else this.impl.send(msg)
  }

  on(fn: (msg: FromWorker) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  onExit(fn: (code: number | null) => void): () => void {
    this.exitListeners.add(fn)
    return () => this.exitListeners.delete(fn)
  }

  /** Sends a message and resolves with the first reply of the given type. */
  request<T extends FromWorker['type']>(msg: ToWorker, reply: T): Promise<Extract<FromWorker, { type: T }>> {
    return new Promise((resolve, reject) => {
      const off = this.on((m) => {
        if (m.type !== reply) return
        off()
        offExit()
        resolve(m as Extract<FromWorker, { type: T }>)
      })
      const offExit = this.onExit((code) => {
        off()
        offExit()
        reject(new Error(`worker ${this.index} exited with code ${code} while waiting for ${reply}`))
      })
      if (this.exited) return reject(new Error(`worker ${this.index} has exited`))
      this.send(msg)
    })
  }

  async kill(): Promise<void> {
    if (this.exited) return
    this.expectedExit = true
    const gone = new Promise<void>((r) => this.impl.once('exit', () => r()))
    if (this.impl instanceof Worker) void this.impl.terminate()
    else this.impl.kill('SIGKILL')
    await gone
  }

  /** Graceful shutdown: tear down worker environments, then exit. Forced after `graceMs`. */
  async shutdown(graceMs = 10_000): Promise<void> {
    if (this.exited) return
    this.expectedExit = true
    const timer = setTimeout(() => void this.kill(), graceMs)
    try {
      await this.request({ type: 'shutdown' }, 'bye').catch(() => {})
    } finally {
      clearTimeout(timer)
    }
    await this.kill()
  }
}

export async function spawnWorker(kind: Pool, init: Omit<InitMessage, 'type' | 'index' | 'port'> & { basePort: number }, index: number, execArgv: string[] = []) {
  const transformFlag = '--experimental-transform-types'
  if (init.transformTypes && ![...process.execArgv, ...execArgv].includes(transformFlag) && !/(?:^|[\s"'])--experimental-transform-types(?=$|[\s"'])/.test(process.env.NODE_OPTIONS ?? '')) {
    execArgv = [...execArgv, transformFlag]
  }
  const handle = new WorkerHandle(kind, index, execArgv)
  const { basePort, ...rest } = init
  await handle.request({ type: 'init', ...rest, index, port: basePort + index * 10 }, 'ready')
  return handle
}
