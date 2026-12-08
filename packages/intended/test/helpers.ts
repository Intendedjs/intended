import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineEnvironment, step, type RunEvent, type Tools } from 'intended'

export const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
export const PACKAGE = fileURLToPath(new URL('..', import.meta.url))
export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url))

/** Copies a fixture into a fresh temp directory with `intended` linked in. */
export function copyFixture(fixture?: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'intended-test-')))
  if (fixture) cpSync(join(FIXTURES, fixture), dir, { recursive: true })
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  symlinkSync(PACKAGE, join(dir, 'node_modules', 'intended'), process.platform === 'win32' ? 'junction' : 'dir')
  return dir
}

export const removeDir = (dir: string) => rmSync(dir, { recursive: true, force: true })

/** A private fixture copy, removed after the intent. */
export function tempProject(t: Tools, fixture?: string): string {
  const dir = copyFixture(fixture)
  t.cleanup(() => removeDir(dir))
  return dir
}

/**
 * Worker-scoped environment holding one CLI run of a fixture, so many intents can assert on the
 * same run without re-running it.
 */
export const fixtureRun = <const N extends string>(name: N, fixture: string, args: string[] = []) =>
  defineEnvironment(name, {
    scope: 'worker',
    setup: async () => {
      const dir = copyFixture(fixture)
      return { dir, ...(await runEvents(dir, args)) }
    },
    teardown: ({ dir }) => removeDir(dir),
  })

/** Step: `{ dir }` holding a private copy of a fixture. */
export const aProject = (fixture: string) => step(`a copy of the "${fixture}" fixture`, (_, t) => ({ dir: tempProject(t, fixture) }))

// Type aliases, not interfaces: only object-literal types merge into the intent context type.
export type CliResult = {
  code: number | null
  stdout: string
  stderr: string
}

const ENV = { ...process.env, CI: '', NO_COLOR: '1', FORCE_COLOR: '0' }

export function cli(cwd: string, args: string[], env: Record<string, string> = {}, signal?: AbortSignal): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...ENV, ...env }, ...(signal ? { signal } : {}) })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d: Buffer) => (stdout += d))
    child.stderr.on('data', (d: Buffer) => (stderr += d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

export type EventsResult = CliResult & {
  events: RunEvent[]
}

/** Runs the CLI with the ndjson reporter and parses the stream. */
export async function runEvents(cwd: string, args: string[] = [], env: Record<string, string> = {}): Promise<EventsResult> {
  const result = await cli(cwd, ['--reporter', 'ndjson', ...args], env)
  const events = result.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as RunEvent)
  return { ...result, events }
}

export const finalEnd = (events: RunEvent[], title: string) => {
  const end = events.find((e) => e.type === 'intent:end' && e.final && e.title === title)
  if (!end || end.type !== 'intent:end') throw new Error(`no final intent:end for "${title}"`)
  return end
}

export const stepsOf = (events: RunEvent[], title: string) => {
  const id = finalEnd(events, title).id
  const attempt = finalEnd(events, title).attempt
  return events.filter((e): e is Extract<RunEvent, { type: 'step:end' }> => e.type === 'step:end' && e.id === id && e.attempt === attempt)
}

export const logsOf = (events: RunEvent[], title: string) => {
  const id = finalEnd(events, title).id
  return events
    .filter((e): e is Extract<RunEvent, { type: 'log' }> => e.type === 'log' && e.id === id)
    .map((e) => e.text)
    .join('')
}

/** Removes run-specific noise so output can be compared with golden files. */
export const normalize = (text: string) =>
  text
    .replace(/\d+ms/g, 'Nms')
    .replace(/time="[\d.]+"/g, 'time="N"')
    .replace(/r_[a-z0-9]+/g, 'r_ID')
