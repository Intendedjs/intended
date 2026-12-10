// Real-world benchmark: real projects' own test suites under their runner, and under Intended after `intended-codemod`.
// radashi is a Vitest project, ts-pattern a Jest one. Only files the codemod converts without a TODO are timed, under
// every runner, so each runs the same tests. The first run clones each project at a pinned commit into bench/.cache
// and installs its dependencies.
// Usage: pnpm bench:realworld [--runs 5] [--suite radashi|ts-pattern]
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { runs: { type: 'string', default: '5' }, suite: { type: 'string' } } })
const RUNS = Number(values.runs)
const REPO = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(REPO, 'packages/intended/src/cli.ts')
const CODEMOD = join(REPO, 'packages/codemod/src/cli.ts')
const VITEST = join(REPO, 'node_modules/vitest')
// Not under node_modules: Node refuses to strip types there.
const CACHE = join(REPO, 'bench/.cache')
const run = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const version = (dir: string) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version as string

type Runner = { label: string; cwd: string; args: string[] }
type Suite = {
  name: string
  url: string
  commit: string
  /** A file present once dependencies are installed. */
  installed: string
  install: string[]
  /** Files that convert without a TODO but still need a manual change, with why. */
  skip?: Record<string, string>
  /** Project setup the converted copy needs beyond the codemod. */
  prepare?(converted: string): void
  runners(files: string[], original: string): Runner[]
}

const suites: Suite[] = [
  {
    name: 'radashi',
    url: 'https://github.com/radashi-org/radashi.git',
    commit: '3abe94b3660ae28caf9b7bf859a541b2fecea373',
    installed: 'node_modules/vitest',
    // Inside this repo's tree, pnpm would otherwise treat radashi as part of the Intended workspace.
    install: ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--ignore-workspace'],
    prepare(converted) {
      // radashi imports itself through a Vitest alias to src/mod.ts. Without its exports (dist/ is not built), a
      // package named radashi in node_modules stands in for the alias.
      const pkg = JSON.parse(readFileSync(join(converted, 'package.json'), 'utf8'))
      for (const key of ['exports', 'main', 'module', 'types']) delete pkg[key]
      writeFileSync(join(converted, 'package.json'), JSON.stringify(pkg, null, 2))
      mkdirSync(join(converted, 'node_modules/radashi'), { recursive: true })
      writeFileSync(join(converted, 'node_modules/radashi/package.json'), '{"name":"radashi","type":"module","exports":"./index.js"}\n')
      writeFileSync(join(converted, 'node_modules/radashi/index.js'), "export * from '../../src/mod.ts'\n")
    },
    runners(files, original) {
      const args = ['run', '--typecheck.enabled=false', '--coverage.enabled=false', ...files]
      const own = join(original, 'node_modules/vitest')
      return [
        { label: `vitest ${version(own)} (radashi's)`, cwd: original, args: [join(own, 'vitest.mjs'), ...args] },
        { label: `vitest ${version(VITEST)} (default)`, cwd: original, args: [join(VITEST, 'vitest.mjs'), ...args] },
        // Intended reuses workers across files (ADR 0004), as Vitest does with isolation off.
        { label: `vitest ${version(VITEST)} --no-isolate`, cwd: original, args: [join(VITEST, 'vitest.mjs'), ...args, '--no-isolate'] },
      ]
    },
  },
  {
    name: 'ts-pattern',
    url: 'https://github.com/gvergnaud/ts-pattern.git',
    commit: '05e20b6698228090ed3d86039db75a81eca2a673',
    installed: 'node_modules/jest',
    install: ['npm', 'ci', '--ignore-scripts'],
    skip: { 'tests/wildcards.test.ts': 'a loop gives several tests one title, which Intended rejects' },
    runners(files, original) {
      const jest = join(original, 'node_modules/jest/bin/jest.js')
      const label = `jest ${version(join(original, 'node_modules/jest'))}`
      // ts-jest type-checks each file by default; Intended only strips types, so transpile-only is the like-for-like row.
      const transpile = JSON.stringify({ testEnvironment: 'node', transform: { '^.+\\.tsx?$': ['ts-jest', { isolatedModules: true }] } })
      return [
        { label: `${label} (ts-pattern's, type-checking)`, cwd: original, args: [jest, '--silent', ...files] },
        { label: `${label}, ts-jest transpile-only`, cwd: original, args: [jest, '--silent', '--config', transpile, ...files] },
      ]
    },
  },
]

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
console.log(`machine: ${cpus()[0]?.model ?? 'unknown CPU'}, ${availableParallelism()} cores, Node ${process.version}; median of ${RUNS} runs after 1 warm-up`)
let failed = false
for (const suite of suites.filter((s) => !values.suite || s.name === values.suite)) {
  const original = join(CACHE, suite.name)
  const converted = join(CACHE, `${suite.name}-intended`)
  if (!existsSync(join(original, suite.installed))) {
    rmSync(original, { recursive: true, force: true })
    mkdirSync(CACHE, { recursive: true })
    run('git', ['clone', '--quiet', '--filter=blob:none', suite.url, original], CACHE)
    run('git', ['checkout', '--quiet', suite.commit], original)
    run(suite.install[0]!, suite.install.slice(1), original)
  }

  // A fresh conversion every time, so the numbers always reflect the current codemod.
  rmSync(converted, { recursive: true, force: true })
  cpSync(original, converted, { recursive: true, filter: (src) => !/[/\\](node_modules|\.git)$/.test(src) })
  const log = spawnSync(process.execPath, [CODEMOD, 'tests/**/*.test.ts'], { cwd: converted, encoding: 'utf8' }).stdout
  suite.prepare?.(converted)
  mkdirSync(join(converted, 'node_modules'), { recursive: true })
  symlinkSync(join(REPO, 'packages/intended'), join(converted, 'node_modules/intended'), process.platform === 'win32' ? 'junction' : 'dir')

  const todo = new Set([...log.matchAll(/TODO {2}(tests\/[^:]+):/g)].map((m) => m[1]))
  // A git pathspec `*` also matches `/`, so this lists nested test files too.
  const all = run('git', ['ls-files', 'tests/*.test.ts'], original).trim().split('\n')
  const clean = all.filter((f) => !todo.has(f.replace(/\.test\.ts$/, '.intent.ts')) && !suite.skip?.[f])
  const runners = [
    { label: 'intended (default)', cwd: converted, args: [CLI, '--reporter', 'compact', ...clean.map((f) => f.replace(/\.test\.ts$/, '.intent.ts'))] },
    ...suite.runners(clean, original),
  ]

  console.log(`\nsuite: ${suite.name}@${suite.commit.slice(0, 7)}, ${clean.length} of ${all.length} test files (the rest need a manual change)`)
  for (const [file, why] of Object.entries(suite.skip ?? {})) console.log(`  skipped ${file}: ${why}`)
  const rows: Array<{ label: string; ms?: number; error?: string }> = []
  for (const r of runners) {
    const times: number[] = []
    let error: string | undefined
    for (let i = 0; i <= RUNS && !error; i++) {
      const start = performance.now()
      const res = spawnSync(process.execPath, r.args, { cwd: r.cwd, encoding: 'utf8', env: { ...process.env, CI: '1', NO_COLOR: '1' } })
      if (res.status !== 0) error = `exit ${res.status}: ${(res.stderr || res.stdout).trim().split('\n').slice(-3).join(' | ')}`
      else if (i > 0) times.push(performance.now() - start)
    }
    rows.push(error ? { label: r.label, error } : { label: r.label, ms: Math.round(median(times)) })
  }

  const fastest = Math.min(...rows.flatMap((r) => (r.ms ? [r.ms] : [])))
  const width = Math.max(...rows.map((r) => r.label.length))
  console.log(`${'runner'.padEnd(width)}  ${'median'.padStart(8)}  vs fastest`)
  for (const r of rows) console.log(`${r.label.padEnd(width)}  ${r.ms ? `${r.ms}ms`.padStart(8) : '       -'}  ${r.ms ? `${(r.ms / fastest).toFixed(2)}×` : r.error}`)
  if (rows.some((r) => r.error)) failed = true
}
if (failed) process.exitCode = 1
