// Real-world benchmark: radashi's own test suite under its Vitest, current Vitest, and Intended after `intended-codemod`.
// Only files the codemod converts without a TODO are timed, under every runner, so each runs the same tests.
// The first run clones radashi at a pinned commit into bench/.cache and installs its dependencies.
// Usage: pnpm bench:realworld [--runs 5]
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { runs: { type: 'string', default: '5' } } })
const RUNS = Number(values.runs)
const REPO = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(REPO, 'packages/intended/src/cli.ts')
const CODEMOD = join(REPO, 'packages/codemod/src/cli.ts')
const VITEST = join(REPO, 'node_modules/vitest')
const COMMIT = '3abe94b3660ae28caf9b7bf859a541b2fecea373'
// Not under node_modules: Node refuses to strip types there.
const CACHE = join(REPO, 'bench/.cache')
const original = join(CACHE, 'radashi')
const converted = join(CACHE, 'radashi-intended')
const run = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

if (!existsSync(join(original, 'node_modules/vitest'))) {
  rmSync(original, { recursive: true, force: true })
  mkdirSync(CACHE, { recursive: true })
  run('git', ['clone', '--quiet', '--filter=blob:none', 'https://github.com/radashi-org/radashi.git', original], CACHE)
  run('git', ['checkout', '--quiet', COMMIT], original)
  // Inside this repo's tree, pnpm would otherwise treat radashi as part of the Intended workspace.
  run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--ignore-workspace'], original)
}

// A fresh conversion every time, so the numbers always reflect the current codemod.
rmSync(converted, { recursive: true, force: true })
cpSync(original, converted, { recursive: true, filter: (src) => !/[/\\](node_modules|\.git)$/.test(src) })
const log = spawnSync(process.execPath, [CODEMOD, 'tests/**/*.test.ts'], { cwd: converted, encoding: 'utf8' }).stdout
// radashi imports itself through a Vitest alias to src/mod.ts. Without its exports (dist/ is not built), a package
// named radashi in node_modules stands in for the alias.
const pkg = JSON.parse(readFileSync(join(converted, 'package.json'), 'utf8'))
for (const key of ['exports', 'main', 'module', 'types']) delete pkg[key]
writeFileSync(join(converted, 'package.json'), JSON.stringify(pkg, null, 2))
mkdirSync(join(converted, 'node_modules/radashi'), { recursive: true })
writeFileSync(join(converted, 'node_modules/radashi/package.json'), '{"name":"radashi","type":"module","exports":"./index.js"}\n')
writeFileSync(join(converted, 'node_modules/radashi/index.js'), "export * from '../../src/mod.ts'\n")
symlinkSync(join(REPO, 'packages/intended'), join(converted, 'node_modules/intended'), process.platform === 'win32' ? 'junction' : 'dir')
// src/oop/Semaphore.ts uses a parameter property, which type stripping alone cannot run.
const config = join(converted, 'intended.config.ts')
writeFileSync(config, readFileSync(config, 'utf8').replace('resolveExtensions: true', 'resolveExtensions: true, transformTypes: true'))

const todo = new Set([...log.matchAll(/TODO {2}(tests\/[^:]+):/g)].map((m) => m[1]))
// A git pathspec `*` also matches `/`, so this lists nested test files too.
const all = run('git', ['ls-files', 'tests/*.test.ts'], original).trim().split('\n')
const clean = all.filter((f) => !todo.has(f.replace(/\.test\.ts$/, '.intent.ts')))
const vitestArgs = ['run', '--typecheck.enabled=false', '--coverage.enabled=false', ...clean]
const version = (dir: string) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version as string
const projectVitest = join(original, 'node_modules/vitest')

type Runner = { label: string; cwd: string; args: string[] }
const runners: Runner[] = [
  { label: 'intended (default)', cwd: converted, args: [CLI, '--reporter', 'compact', ...clean.map((f) => f.replace(/\.test\.ts$/, '.intent.ts'))] },
  { label: `vitest ${version(projectVitest)} (radashi's)`, cwd: original, args: [join(projectVitest, 'vitest.mjs'), ...vitestArgs] },
  { label: `vitest ${version(VITEST)} (default)`, cwd: original, args: [join(VITEST, 'vitest.mjs'), ...vitestArgs] },
  // Intended reuses workers across files (ADR 0004), as Vitest does with isolation off.
  { label: `vitest ${version(VITEST)} --no-isolate`, cwd: original, args: [join(VITEST, 'vitest.mjs'), ...vitestArgs, '--no-isolate'] },
]

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
console.log(`suite: radashi@${COMMIT.slice(0, 7)}, ${clean.length} of ${all.length} test files (the rest need manual codemod TODOs), median of ${RUNS} runs after 1 warm-up`)
console.log(`machine: ${cpus()[0]?.model ?? 'unknown CPU'}, ${availableParallelism()} cores, Node ${process.version}`)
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
console.log(`\n${'runner'.padEnd(width)}  ${'median'.padStart(8)}  vs fastest`)
for (const r of rows) console.log(`${r.label.padEnd(width)}  ${r.ms ? `${r.ms}ms`.padStart(8) : '       -'}  ${r.ms ? `${(r.ms / fastest).toFixed(2)}×` : r.error}`)
if (rows.some((r) => r.error)) process.exitCode = 1
