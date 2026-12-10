// Synthetic benchmark: the same suite for Intended, node:test, Vitest, Jest and Mocha, timed end to end.
// Usage: pnpm bench [--files 24] [--per-file 20] [--work-ms 15] [--runs 5]
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: { files: { type: 'string', default: '24' }, 'per-file': { type: 'string', default: '20' }, 'work-ms': { type: 'string', default: '15' }, runs: { type: 'string', default: '5' } },
})
const FILES = Number(values.files)
const PER_FILE = Number(values['per-file'])
const WORK_MS = Number(values['work-ms'])
const RUNS = Number(values.runs)
const REPO = fileURLToPath(new URL('..', import.meta.url))
const MODULES = join(REPO, 'node_modules')
const CLI = join(REPO, 'packages/intended/src/cli.ts')
const link = (from: string, to: string) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir')

// Each test does a little CPU work and a little waiting, like a typical integration-ish unit test.
const work = `const work = async (n) => { let x = 0; for (let i = 0; i < 20_000; i++) x += Math.sqrt(i * n); await new Promise((r) => setTimeout(r, ${WORK_MS})); return x }`
const cases = Array.from({ length: PER_FILE }, (_, i) => i)

/** One project per runner, so no runner can pick up another's files. */
type Suite = { name: string; file: (f: number) => string; body: string; deps: string[]; type?: 'commonjs' }
const root = mkdtempSync(join(tmpdir(), 'intended-bench-'))
const suites: Suite[] = [
  {
    name: 'intended',
    file: (f) => `s${f}.intent.js`,
    body: `import { intent, expect } from 'intended'\n${work}\n${cases.map((i) => `intent('case ${i}').when('working', async () => ({ x: await work(${i + 1}) })).then('positive', ({ x }) => expect(x).toBeGreaterThanOrEqual(0))`).join('\n')}`,
    deps: [],
  },
  {
    name: 'node-test',
    file: (f) => `s${f}.test.js`,
    body: `import { test } from 'node:test'\nimport assert from 'node:assert'\n${work}\n${cases.map((i) => `test('case ${i}', async () => { assert.ok((await work(${i + 1})) >= 0) })`).join('\n')}`,
    deps: [],
  },
  {
    name: 'vitest',
    file: (f) => `s${f}.test.js`,
    body: `import { test, expect } from 'vitest'\n${work}\n${cases.map((i) => `test('case ${i}', async () => { expect(await work(${i + 1})).toBeGreaterThanOrEqual(0) })`).join('\n')}`,
    deps: ['vitest'],
  },
  {
    // CommonJS with Jest's globals: Jest's default setup (its ESM support is experimental).
    name: 'jest',
    file: (f) => `s${f}.test.js`,
    body: `${work}\n${cases.map((i) => `test('case ${i}', async () => { expect(await work(${i + 1})).toBeGreaterThanOrEqual(0) })`).join('\n')}`,
    deps: [],
    type: 'commonjs',
  },
  {
    name: 'mocha',
    file: (f) => `s${f}.test.js`,
    body: `import assert from 'node:assert'\n${work}\n${cases.map((i) => `it('case ${i}', async () => { assert.ok((await work(${i + 1})) >= 0) })`).join('\n')}`,
    deps: [],
  },
]
const dirOf = (name: string) => join(root, name)
for (const s of suites) {
  mkdirSync(join(dirOf(s.name), 'node_modules'), { recursive: true })
  writeFileSync(join(dirOf(s.name), 'package.json'), JSON.stringify({ type: s.type ?? 'module' }))
  for (const dep of s.deps) link(join(MODULES, dep), join(dirOf(s.name), 'node_modules', dep))
  for (let f = 0; f < FILES; f++) writeFileSync(join(dirOf(s.name), s.file(f)), s.body)
}
link(join(REPO, 'packages/intended'), join(dirOf('intended'), 'node_modules/intended'))

const testFiles = Array.from({ length: FILES }, (_, f) => `s${f}.test.js`)
const jobs = String(Math.max(1, availableParallelism() - 1))
const VITEST = join(MODULES, 'vitest/vitest.mjs')
const MOCHA = join(MODULES, 'mocha/bin/mocha.js')
const JEST = join(MODULES, 'jest/bin/jest.js')
type Runner = { label: string; suite: string; args: string[]; needs?: string }
const runners: Runner[] = [
  { label: 'intended (threads, file isolation)', suite: 'intended', args: [CLI, '--reporter', 'compact'] },
  { label: 'intended (threads, intent isolation)', suite: 'intended', args: [CLI, '--reporter', 'compact', '--isolation', 'intent'] },
  { label: 'intended (processes)', suite: 'intended', args: [CLI, '--reporter', 'compact', '--pool', 'processes'] },
  { label: 'node:test', suite: 'node-test', args: ['--test', '--test-reporter=dot', ...testFiles] },
  { label: 'vitest (threads)', suite: 'vitest', args: [VITEST, 'run', '--pool', 'threads', '--reporter', 'dot'], needs: VITEST },
  { label: 'vitest (forks, default)', suite: 'vitest', args: [VITEST, 'run', '--reporter', 'dot'], needs: VITEST },
  { label: 'jest (default)', suite: 'jest', args: [JEST, '--ci'], needs: JEST },
  { label: 'mocha (serial, default)', suite: 'mocha', args: [MOCHA, '--reporter', 'dot', ...testFiles], needs: MOCHA },
  { label: 'mocha --parallel', suite: 'mocha', args: [MOCHA, '--parallel', '--jobs', jobs, '--reporter', 'dot', ...testFiles], needs: MOCHA },
]

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
console.log(`suite: ${FILES} files × ${PER_FILE} tests (~${WORK_MS}ms wait + CPU each), median of ${RUNS} runs after 1 warm-up`)
console.log(`machine: ${cpus()[0]?.model ?? 'unknown CPU'}, ${availableParallelism()} cores, Node ${process.version}`)

const rows: Array<{ label: string; ms?: number; error?: string }> = []
for (const r of runners) {
  if (r.needs && !existsSync(r.needs)) {
    rows.push({ label: r.label, error: 'not installed' })
    continue
  }
  const times: number[] = []
  let error: string | undefined
  // Warm-up first (OS file cache, Intended's duration cache), then the measured runs.
  for (let i = 0; i <= RUNS && !error; i++) {
    const start = performance.now()
    const res = spawnSync(process.execPath, r.args, { cwd: dirOf(r.suite), encoding: 'utf8', env: { ...process.env, CI: '1', NO_COLOR: '1' } })
    if (res.status !== 0) error = `exit ${res.status}: ${(res.stderr || res.stdout).trim().split('\n').slice(-3).join(' | ')}`
    else if (i > 0) times.push(performance.now() - start)
  }
  rows.push(error ? { label: r.label, error } : { label: r.label, ms: Math.round(median(times)) })
}

const fastest = Math.min(...rows.flatMap((r) => (r.ms ? [r.ms] : [])))
const width = Math.max(...rows.map((r) => r.label.length))
console.log(`\n${'runner'.padEnd(width)}  ${'median'.padStart(8)}  vs fastest`)
for (const r of rows) console.log(`${r.label.padEnd(width)}  ${r.ms ? `${r.ms}ms`.padStart(8) : '       -'}  ${r.ms ? `${(r.ms / fastest).toFixed(2)}×` : r.error}`)
rmSync(root, { recursive: true, force: true })
if (rows.some((r) => r.error)) process.exitCode = 1
