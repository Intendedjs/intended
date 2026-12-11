// Real-world benchmark: real projects' own test suites under their runner, and under Intended after `intended-codemod`.
// radashi is a Vitest project, ts-pattern a Jest one. Only files the codemod converts without a TODO are timed, under
// every runner, so each runs the same tests. The first run clones each project at a pinned commit into bench/.cache
// and installs its dependencies.
// --intended-workers adds a tuned comparison; the default runner always stays in the table.
// Usage: pnpm bench:realworld [--runs 5] [--suite radashi|ts-pattern|pathe] [--intended-workers 2] [--packed]
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs, stripVTControlCharacters } from 'node:util'

const { values } = parseArgs({ options: { runs: { type: 'string', default: '5' }, suite: { type: 'string' }, 'intended-workers': { type: 'string' }, packed: { type: 'boolean' } } })
const RUNS = Number(values.runs)
assert(Number.isSafeInteger(RUNS) && RUNS > 0, '--runs must be a positive integer')
const intendedWorkers = values['intended-workers'] === undefined ? undefined : Number(values['intended-workers'])
assert(intendedWorkers === undefined || Number.isSafeInteger(intendedWorkers) && intendedWorkers > 0, '--intended-workers must be a positive integer')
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
  /** Test pathspec, relative to the project root. */
  tests?: string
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
    name: 'pathe',
    url: 'https://github.com/unjs/pathe.git',
    commit: '614844ba1f7f34f051959f3d1a953c54eaeaf3b2',
    installed: 'node_modules/vitest',
    tests: 'test/*.spec.ts',
    prepare(converted) {
      // Pathe's table repeats a join case. Vitest runs both; Intended ids come from titles, so number the rows by hand.
      const file = join(converted, 'test/index.intent.ts')
      const source = readFileSync(file, 'utf8')
      const edited = source.replace('for (const item of items) {', 'for (const [row, item] of items.entries()) {').replaceAll('intent(`${name}(', 'intent(`#${row} ${name}(')
      assert(edited.split('#${row}').length === 3 && edited.includes('items.entries()'), 'pathe: the row-numbering edit no longer applies')
      writeFileSync(file, edited)
    },
    install: ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--ignore-workspace', '--config.manage-package-manager-versions=false', '--config.package-manager-strict=false'],
    runners(files, original) {
      const own = join(original, 'node_modules/vitest')
      const args = ['run', '--coverage.enabled=false', ...files]
      return [
        { label: `vitest ${version(own)} (pathe's)`, cwd: original, args: [join(own, 'vitest.mjs'), ...args] },
        { label: `vitest ${version(VITEST)} (default)`, cwd: original, args: [join(VITEST, 'vitest.mjs'), ...args] },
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
    skip: {
      // Duplicate titles stay an error, and the codemod leaves titles made from a loop's values as written.
      'tests/wildcards.test.ts': "its loop titles (`should match ${typeof value} values`) repeat; put the index in them",
    },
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

assert(!values.suite || suites.some(s => s.name === values.suite), `unknown suite: ${values.suite}`)
const passed = (output: string) => {
  const match = stripVTControlCharacters(output).match(/^(?:✓ |\s*Tests:?\s+)(\d+) passed/m)
  assert(match, 'runner did not report a passing test count')
  return Number(match[1])
}
assert.equal(passed('✓ 343 passed (343) in 200ms'), 343)
assert.equal(passed(' Test Files 1 passed (1)\n      Tests 343 passed (343)'), 343)
assert.equal(passed('Test Suites: 53 passed, 53 total\nTests: 480 passed, 480 total'), 480)
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
console.log(`machine: ${cpus()[0]?.model ?? 'unknown CPU'}, ${availableParallelism()} cores, Node ${process.version}; median of ${RUNS} runs after 1 warm-up`)
let failed = false
let packedRoot: string | undefined
if (values.packed) {
  packedRoot = realpathSync(mkdtempSync(join(tmpdir(), 'intended-realworld-')))
  process.once('exit', () => { if (packedRoot) rmSync(packedRoot, { recursive: true, force: true }) })
  run('pnpm', ['--filter', 'intended', 'build'], REPO)
  run('pnpm', ['pack', '--pack-destination', packedRoot], join(REPO, 'packages/intended'))
  const archives = readdirSync(packedRoot).filter(file => file.endsWith('.tgz'))
  assert.equal(archives.length, 1)
  writeFileSync(join(packedRoot, 'package.json'), '{"private":true,"type":"module"}')
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', join(packedRoot, archives[0]!)], packedRoot)
}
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

  if (run('git', ['rev-parse', 'HEAD'], original).trim() !== suite.commit) throw new Error(`stale cache: ${original} is not pinned to ${suite.commit}`)

  // A fresh conversion every time, so the numbers always reflect the current codemod.
  rmSync(converted, { recursive: true, force: true })
  cpSync(original, converted, { recursive: true, filter: (src) => !/[/\\](node_modules|\.git)$/.test(src) })
  const conversion = spawnSync(process.execPath, [CODEMOD, suite.tests ?? 'tests/**/*.test.ts'], { cwd: converted, encoding: 'utf8' })
  if (conversion.status !== 0) throw new Error(`codemod failed for ${suite.name}: ${conversion.stderr}`)
  const log = conversion.stdout
  suite.prepare?.(converted)
  mkdirSync(join(converted, 'node_modules'), { recursive: true })
  for (const entry of readdirSync(join(original, 'node_modules'))) {
    if (entry.startsWith('.') || entry === 'intended' || existsSync(join(converted, 'node_modules', entry))) continue
    symlinkSync(join(original, 'node_modules', entry), join(converted, 'node_modules', entry), process.platform === 'win32' ? 'junction' : 'dir')
  }
  symlinkSync(join(REPO, 'packages/intended'), join(converted, 'node_modules/intended'), process.platform === 'win32' ? 'junction' : 'dir')

  const todo = new Set([...log.matchAll(/TODO {2}([^:\n]+\.(?:intent|test|spec)\.ts):/g)].map((m) => m[1]))
  // A git pathspec `*` also matches `/`, so this lists nested test files too.
  const all = run('git', ['ls-files', suite.tests ?? 'tests/*.test.ts'], original).trim().split('\n')
  const clean = all.filter((f) => !todo.has(f.replace(/\.(?:test|spec)\.ts$/, '.intent.ts')) && !suite.skip?.[f])
  assert(clean.length > 0, `${suite.name}: no tests selected`)
  const intendedArgs = [CLI, '--reporter', 'compact', ...clean.map((f) => f.replace(/\.(?:test|spec)\.ts$/, '.intent.ts'))]
  const runners = [
    { label: 'intended (default)', cwd: converted, args: intendedArgs },
    ...(intendedWorkers === undefined ? [] : [{ label: `intended (${intendedWorkers} workers)`, cwd: converted, args: [...intendedArgs, '--workers', String(intendedWorkers)] }]),
    ...suite.runners(clean, original),
  ]
  if (packedRoot) {
    const project = join(packedRoot, suite.name)
    cpSync(converted, project, { recursive: true, filter: file => !/[/\\](node_modules|\.git)$/.test(file) })
    mkdirSync(join(project, 'node_modules'), { recursive: true })
    // Keep project dependencies pinned and identical; replace only the Intended runtime.
    for (const entry of readdirSync(join(converted, 'node_modules'))) {
      if (entry.startsWith('.') || entry === 'intended') continue
      cpSync(join(converted, 'node_modules', entry), join(project, 'node_modules', entry), { recursive: true })
    }
    const installed = join(project, 'node_modules/intended')
    cpSync(join(packedRoot, 'node_modules/intended'), installed, { recursive: true })
    assert.equal(realpathSync(installed), installed, 'packed runtime must not be a workspace link')
    assert(!existsSync(join(installed, 'src')), 'tarball must not contain runtime TypeScript source')
    const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
    assert.equal(manifest.exports['.'].default, './dist/index.js')
    const cli = join(installed, 'dist/cli.js')
    const args = [cli, ...intendedArgs.slice(1)]
    // Audit separately so loader instrumentation never affects the timed runs. Workers inherit --import.
    const auditLog = join(packedRoot, `${suite.name}-modules.ndjson`)
    const audit = join(packedRoot, `${suite.name}-audit.mjs`)
    writeFileSync(audit, `import { registerHooks } from 'node:module'
import { appendFileSync } from 'node:fs'
const workspace = ${JSON.stringify(pathToFileURL(join(REPO, 'packages/intended')).href + '/')}
const installed = ${JSON.stringify(pathToFileURL(installed).href + '/')}
registerHooks({ load(url, context, nextLoad) {
  if (url.startsWith(workspace)) throw new Error('packed benchmark loaded workspace runtime: ' + url)
  if (url.startsWith(installed)) {
    if (!['.js', '.json'].some(extension => new URL(url).pathname.endsWith(extension))) throw new Error('packed runtime is not JavaScript: ' + url)
    appendFileSync(${JSON.stringify(auditLog)}, JSON.stringify(url) + ${JSON.stringify('\n')})
  }
  return nextLoad(url, context)
} })
`)
    const auditOutput = run(process.execPath, ['--import', audit, ...args], project)
    assert(passed(auditOutput) > 0, 'packed audit ran no passing tests')
    const loaded = readFileSync(auditLog, 'utf8').trim().split('\n').map(line => JSON.parse(line) as string)
    for (const file of ['cli.js', 'worker.js', 'index.js', 'dsl.js', 'expect.js']) assert(loaded.some(url => url.endsWith('/' + file)), `audit did not observe packed ${file}`)
    console.log(`packed audit (${suite.name}): CLI, workers and test imports use installed JavaScript`)
    runners.splice(intendedWorkers === undefined ? 1 : 2, 0,
      { label: 'intended packed JS (default)', cwd: project, args },
      ...(intendedWorkers === undefined ? [] : [{ label: `intended packed JS (${intendedWorkers} workers)`, cwd: project, args: [...args, '--workers', String(intendedWorkers)] }]),
    )
  }

  console.log(`\nsuite: ${suite.name}@${suite.commit.slice(0, 7)}, ${clean.length} of ${all.length} test files (the rest need a manual change)`)
  for (const [file, why] of Object.entries(suite.skip ?? {})) console.log(`  skipped ${file}: ${why}`)
  const rows: Array<{ label: string; ms?: number; error?: string }> = []
  let expectedCount: number | undefined
  for (const r of runners) {
    const times: number[] = []
    let error: string | undefined
    for (let i = 0; i <= RUNS && !error; i++) {
      const start = performance.now()
      const res = spawnSync(process.execPath, r.args, { cwd: r.cwd, encoding: 'utf8', env: { ...process.env, CI: '1', NO_COLOR: '1' } })
      if (res.status !== 0) error = `exit ${res.status}: ${(res.stderr || res.stdout).trim().split('\n').slice(-3).join(' | ')}`
      else {
        const count = passed(res.stdout + '\n' + res.stderr)
        expectedCount ??= count
        assert.equal(count, expectedCount, `${suite.name}: ${r.label} ran a different number of passing tests`)
        if (i > 0) times.push(performance.now() - start)
      }
    }
    rows.push(error ? { label: r.label, error } : { label: r.label, ms: Math.round(median(times)) })
  }

  console.log(`  verified ${expectedCount ?? 0} passing tests per runner`)
  const fastest = Math.min(...rows.flatMap((r) => (r.ms ? [r.ms] : [])))
  const width = Math.max(...rows.map((r) => r.label.length))
  console.log(`${'runner'.padEnd(width)}  ${'median'.padStart(8)}  vs fastest`)
  for (const r of rows) console.log(`${r.label.padEnd(width)}  ${r.ms ? `${r.ms}ms`.padStart(8) : '       -'}  ${r.ms ? `${(r.ms / fastest).toFixed(2)}×` : r.error}`)
  if (rows.some((r) => r.error)) failed = true
}
if (failed) process.exitCode = 1
