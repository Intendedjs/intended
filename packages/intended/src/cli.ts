#!/usr/bin/env node
import { mkdirSync, watch, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { intentFiles, list, run, readLastRun, type RunOptions } from './api.ts'
import { affectedTestFiles } from './changed.ts'
import { renderCoverage, summarize, toLcov, type Coverage } from './coverage.ts'
import type { Isolation } from './events.ts'
import type { Pool } from './config.ts'
import { init } from './init.ts'
import { REPORTERS, renderSpec, type Reporter, type ReporterName } from './reporters.ts'

const HELP = `intended - given/when/then tests with typed context

Usage
  intended [run] [paths...] [options]   run intents (default command)
  intended list [--json]                discover intents without running them
  intended rerun --failed               rerun the last run's failures
  intended spec [--format md|text]      print the living spec from intent titles
  intended mcp                          start the MCP server on stdio (needs @intendedjs/mcp)
  intended init [--e2e] [--agents]      scaffold config, an example and agent guidance

Selection
  --id <id>             exact intent ID (repeatable); "file::Feature > " selects a feature
  --grep <regex>        match intent IDs (case-insensitive)
  --tag <t>             only intents with this tag (repeatable)
  --exclude-tag <t>     skip intents with this tag (repeatable)
  --changed [ref]       only files affected by git changes since ref (default HEAD)
  --shard <i/n>         run shard i of n
  --allow-only          allow .only when CI is set

Execution
  --isolation <mode>    file (default) | intent | serial
  --pool <kind>         threads (default) | processes
  --workers <n>         worker count (default: CPUs - 1)
  --timeout <ms>        per-intent timeout (default 5000)
  --retries <n>         retry failing intents; pass-after-fail is reported as flaky
  --repeat <n>          run each intent n times; mixed outcomes are reported as flaky
  --pass-rate <p>       require a passing fraction (0 < p <= 1) with --repeat > 1
  --seed <n>            shuffle order deterministically; seeds t.random()
  --bail [n]            stop after n failures (default 1)
  -u, --update-snapshots  rewrite changed snapshots, remove obsolete ones
  --coverage            line, branch and function coverage of your source files; writes .intended/coverage/lcov.info
  --coverage-min <pct>  fail the run when line coverage is below pct (implies --coverage)
  --max-concurrency <n> concurrent intents per worker (default 5)
  --watch               rerun affected intents on file changes
  --inspect             debug: one process with Node's inspector, one intent at a time, no timeouts
  --inspect-brk         same, paused before the first test file loads
  --pass-with-no-intents  exit 0 when nothing matches

Output
  --reporter <name[=file]>  tree | compact | ndjson | junit | teamcity | html[=dir] (repeatable)
  --output <file>           destination for ndjson/junit without =file
  --json                    (list) print the intent tree as JSON
  --config <file>           config file (default: intended.config.ts)
  -h, --help                this help
  -v, --version             print the version

Exit codes: 0 passed, 1 failures, 2 usage or config error, 3 nothing matched.
`

const COMMANDS = new Set(['run', 'list', 'rerun', 'spec', 'mcp', 'init'])

async function main(argv: string[]): Promise<number> {
  let args: ReturnType<typeof parse>
  try {
    args = parse(argv)
  } catch (err) {
    process.stderr.write(`error: ${(err as Error).message}\n\n${HELP}`)
    return 2
  }
  const { values: v, positionals } = args
  if (v.help) {
    process.stdout.write(HELP)
    return 0
  }
  if (v.version) {
    // src/cli.ts and dist/cli.js both sit one level below package.json.
    process.stdout.write(`${(createRequire(import.meta.url)('../package.json') as { version: string }).version}\n`)
    return 0
  }
  const command = COMMANDS.has(positionals[0] ?? '') ? positionals.shift()! : 'run'
  const select = {
    ...(v.config ? { config: v.config } : {}),
    ...(positionals.length ? { paths: positionals } : {}),
    ...(v.id ? { ids: v.id } : {}),
    ...(v.grep ? { grep: v.grep } : {}),
    ...(v.tag ? { tags: v.tag } : {}),
    ...(v['exclude-tag'] ? { excludeTags: v['exclude-tag'] } : {}),
    ...(v.shard ? { shard: v.shard } : {}),
    ...(v.changed !== undefined ? { changed: v.changed === '' || v.changed === 'true' ? (true as const) : v.changed } : {}),
    ...(v['allow-only'] ? { allowOnly: true } : {}),
    ...(v.pool ? { pool: v.pool as Pool } : {}),
    ...(v.workers ? { workers: int(v.workers, 'workers') } : {}),
  }

  switch (command) {
    case 'init':
      init(process.cwd(), { e2e: !!v.e2e, agents: !!v.agents }, (line) => process.stdout.write(line + '\n'))
      return 0
    case 'mcp': {
      const require = createRequire(join(process.cwd(), 'noop.js'))
      let entry: string
      try {
        entry = require.resolve('@intendedjs/mcp')
      } catch {
        process.stderr.write('error: @intendedjs/mcp is not installed. Run: npm i -D @intendedjs/mcp\n')
        return 2
      }
      const mod = (await import(pathToFileURL(entry).href)) as { serve(root: string): Promise<void> }
      await mod.serve(process.cwd())
      return -1 // keep the process alive; the transport owns the lifecycle
    }
    case 'list':
    case 'spec': {
      const result = await list(select)
      for (const e of result.errors) process.stderr.write(`error: failed to load ${e.file}: ${e.message}\n`)
      if (command === 'spec') process.stdout.write(renderSpec(result.intents, v.format === 'text' ? 'text' : 'md'))
      else if (v.json) process.stdout.write(JSON.stringify({ v: 1, intents: result.intents, errors: result.errors }, null, 2) + '\n')
      else for (const i of result.intents) process.stdout.write(`${i.id}${i.tags.length ? `  [${i.tags.join(', ')}]` : ''}\n`)
      return result.errors.length ? 1 : 0
    }
    case 'rerun': {
      const last = readLastRun(process.cwd())
      if (!last) {
        process.stderr.write('error: no previous run found in .intended/last-run.json\n')
        return 2
      }
      if (!last.failed.length) {
        process.stdout.write('nothing to rerun: the last run had no failures\n')
        return 0
      }
      return runOnce({ ...select, failed: true, ...runFlags(v) }, v)
    }
    default: {
      const opts: RunOptions = { ...select, ...runFlags(v) }
      if (!v.watch) return runOnce(opts, v)
      return watchLoop(opts, v)
    }
  }
}

/** Flags whose value is optional (`--bail`, `--changed`): give them an empty value when none follows. */
const OPTIONAL_VALUE = new Set(['--bail', '--changed'])

function parse(argv: string[]) {
  const args = argv.flatMap((a, i) => (OPTIONAL_VALUE.has(a) && (argv[i + 1] === undefined || argv[i + 1]!.startsWith('-')) ? [a, ''] : [a]))
  return parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      config: { type: 'string' },
      id: { type: 'string', multiple: true },
      grep: { type: 'string', short: 'g' },
      tag: { type: 'string', multiple: true },
      'exclude-tag': { type: 'string', multiple: true },
      changed: { type: 'string' },
      shard: { type: 'string' },
      'allow-only': { type: 'boolean' },
      isolation: { type: 'string' },
      pool: { type: 'string' },
      workers: { type: 'string', short: 'w' },
      timeout: { type: 'string' },
      retries: { type: 'string' },
      repeat: { type: 'string' },
      'pass-rate': { type: 'string' },
      seed: { type: 'string' },
      bail: { type: 'string' },
      'max-concurrency': { type: 'string' },
      watch: { type: 'boolean' },
      'pass-with-no-intents': { type: 'boolean' },
      coverage: { type: 'boolean' },
      'update-snapshots': { type: 'boolean', short: 'u' },
      inspect: { type: 'boolean' },
      'inspect-brk': { type: 'boolean' },
      'coverage-min': { type: 'string' },
      failed: { type: 'boolean' },
      reporter: { type: 'string', short: 'r', multiple: true },
      output: { type: 'string', short: 'o' },
      json: { type: 'boolean' },
      format: { type: 'string' },
      e2e: { type: 'boolean' },
      agents: { type: 'boolean' },
    },
  })
}
type Values = ReturnType<typeof parse>['values']

function int(value: string, name: string): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a non-negative integer (got "${value}")`)
  return n
}

function runFlags(v: Values): Partial<RunOptions> {
  return {
    ...(v.isolation ? { isolation: v.isolation as Isolation } : {}),
    ...(v.timeout ? { timeout: int(v.timeout, 'timeout') } : {}),
    ...(v.retries ? { retries: int(v.retries, 'retries') } : {}),
    ...(v.repeat ? { repeat: int(v.repeat, 'repeat') } : {}),
    ...(v['pass-rate'] !== undefined ? { passRate: Number(v['pass-rate']) } : {}),
    ...(v.seed ? { seed: int(v.seed, 'seed') } : {}),
    ...(v.bail !== undefined ? { bail: v.bail === '' ? 1 : int(v.bail, 'bail') } : {}),
    ...(v['max-concurrency'] ? { maxConcurrency: int(v['max-concurrency'], 'max-concurrency') } : {}),
    ...(v['pass-with-no-intents'] ? { passWithNoIntents: true } : {}),
    ...(v.coverage || v['coverage-min'] ? { coverage: true } : {}),
    ...(v['update-snapshots'] ? { updateSnapshots: true } : {}),
    ...(v['inspect-brk'] ? { inspect: 'inspect-brk' as const } : v.inspect ? { inspect: 'inspect' as const } : {}),
  }
}

/** Reporters that produce one machine-readable document: `--output` applies to them, and without it they own stdout. */
const MACHINE = new Set(['ndjson', 'junit', 'teamcity'])

function makeReporters(v: Values): Reporter[] {
  const tty = !!process.stdout.isTTY && !process.env.CI
  const color = process.env.FORCE_COLOR ? process.env.FORCE_COLOR !== '0' : tty && !process.env.NO_COLOR
  const specs = v.reporter?.length ? v.reporter : [tty ? 'tree' : 'compact']
  return specs.map((spec) => {
    const [name, file] = spec.split('=') as [string, string | undefined]
    const factory = REPORTERS[name as ReporterName]
    if (!factory) throw new Error(`unknown reporter "${name}" (${Object.keys(REPORTERS).join(', ')})`)
    const output = file ?? (MACHINE.has(name) ? v.output : undefined)
    return factory({ write: (s) => (MACHINE.has(name) ? process.stdout : humanOut(v)).write(s), color: color && !output, live: tty && name === 'tree', ...(output ? { output } : {}) })
  })
}

async function runOnce(opts: RunOptions, v: Values): Promise<number> {
  const reporters = makeReporters(v)
  const { exitCode, coverage } = await run(opts, (e) => reporters.forEach((r) => r.onEvent(e)))
  reporters.forEach((r) => r.close?.())
  if (!coverage) return exitCode
  return reportCoverage(coverage, resolve(opts.root ?? process.cwd()), v, exitCode)
}

/** Prints the coverage table, writes `.intended/coverage/lcov.info`, and applies `--coverage-min`. */
function reportCoverage(coverage: Coverage, root: string, v: Values, exitCode: number): number {
  const summary = summarize(coverage)
  const out = humanOut(v)
  out.write(renderCoverage(summary, root))
  const dir = join(root, '.intended', 'coverage')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'lcov.info'), toLcov(coverage))
  const min = v['coverage-min'] === undefined ? undefined : Number(v['coverage-min'])
  if (min !== undefined && !(min >= 0 && min <= 100)) throw new Error(`--coverage-min must be a percentage (got "${v['coverage-min']}")`)
  if (min !== undefined && summary.pct < min) {
    out.write(`coverage ${summary.pct.toFixed(1)}% is below --coverage-min ${min}%\n`)
    return exitCode || 1
  }
  return exitCode
}

/** Where text for people goes: stdout, unless a machine-readable reporter (ndjson, junit, teamcity) owns it. */
function humanOut(v: Values): NodeJS.WriteStream {
  return (v.reporter ?? []).some((spec) => MACHINE.has(spec) && !v.output) ? process.stderr : process.stdout
}

async function watchLoop(opts: RunOptions, v: Values): Promise<number> {
  const root = resolve(opts.root ?? process.cwd())
  const out = humanOut(v)
  await runOnce(opts, v)
  const pending = new Set<string>()
  let timer: NodeJS.Timeout | undefined
  let running = Promise.resolve()
  const watcher = watch(root, { recursive: true }, (_event, name) => {
    if (!name || /(^|[\\/])(node_modules|\.git|\.intended|dist)([\\/]|$)/.test(name)) return
    pending.add(resolve(root, name))
    clearTimeout(timer)
    timer = setTimeout(() => {
      const changed = [...pending]
      pending.clear()
      running = running.then(async () => {
        const files = await intentFiles(opts)
        const affected = affectedTestFiles(files, changed)
        const rel = changed.map((c) => c.slice(root.length + 1)).join(', ')
        if (!affected.length) return void out.write(`\nchanged ${rel}: no intents affected\n`)
        out.write(`\nchanged ${rel}: rerunning ${affected.length} file(s)\n`)
        await runOnce({ ...opts, paths: affected }, v)
      }).catch((err: unknown) => {
        // One broken rerun must not stop the watcher.
        process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`)
      })
    }, 150)
  })
  out.write('\nwatching for changes (ctrl-c to exit)\n')
  return new Promise((_, reject) => watcher.on('error', (error) => {
    watcher.close()
    clearTimeout(timer)
    reject(error)
  })) // runs until interrupted or watching fails
}

// `intended list | head` closes the pipe early; that is not an error.
for (const stream of [process.stdout, process.stderr])
  stream.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(process.exitCode ?? 0)
    throw err
  })

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code
  },
  (err: unknown) => {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 2
  },
)
