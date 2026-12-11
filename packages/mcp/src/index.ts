import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { extname, relative, resolve, sep } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { list, readLastRun, run, summarize, type Coverage, type RunEvent, type SelectOptions } from 'intended/api'
import { compact, renderSpec } from 'intended/reporters'

const filters = {
  grep: z.string().optional().describe('Case-insensitive regex matched against intent IDs'),
  tags: z.array(z.string()).optional().describe('Only intents with any of these tags'),
  files: z.array(z.string()).optional().describe('File or directory paths, relative to the project root'),
}

type Filters = { grep?: string | undefined; tags?: string[] | undefined; files?: string[] | undefined; ids?: string[] | undefined }

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })

const TEXT_ARTIFACT = new Set(['.txt', '.yml', '.yaml', '.md', '.json', '.log'])
const MAX_INLINE = 20_000

/** Source lines around `file:line:col`, with the failing line marked. */
export function sourceExcerpt(root: string, loc: string | undefined, around = 3): string | undefined {
  const m = loc && /^(.*):(\d+):\d+$/.exec(loc)
  if (!m) return undefined
  try {
    const lines = readFileSync(resolve(root, m[1]!), 'utf8').split('\n')
    const at = Number(m[2])
    const from = Math.max(1, at - around)
    return lines
      .slice(from - 1, at + around)
      .map((l, i) => `${from + i === at ? '>' : ' '} ${String(from + i).padStart(4)} | ${l}`)
      .join('\n')
  } catch {
    return undefined
  }
}

const pct = (covered: number, total: number) => `${(total ? (covered / total) * 100 : 100).toFixed(1)}%`

/** Agent-sized coverage: totals, then the least covered files with uncovered functions and source excerpts. */
export function describeCoverage(root: string, coverage: Coverage, run: { passed: number; failed: number }, maxFiles: number): string {
  const s = summarize(coverage)
  const head = `Coverage from ${run.passed + run.failed} intents${run.failed ? ` (${run.failed} failed: fix those first)` : ''}: lines ${pct(s.lines.covered, s.lines.total)}, branches ${pct(s.branches.covered, s.branches.total)}, functions ${pct(s.functions.covered, s.functions.total)}.`
  const gaps = s.files.filter((f) => f.uncovered.length).sort((a, b) => a.lines.covered / a.lines.total - b.lines.covered / b.lines.total || b.uncovered.length - a.uncovered.length)
  if (!gaps.length) return `${head}\nEvery line of every source file is covered.`
  const blocks = gaps.slice(0, maxFiles).map((f) => {
    const rel = relative(root, f.file).split(sep).join('/')
    const fns = Object.entries(coverage[f.file]!.functions)
      .filter(([, n]) => n === 0)
      .map(([k]) => `${k.slice(k.indexOf(':') + 1)} (line ${k.slice(0, k.indexOf(':'))})`)
    let lines: string[] = []
    try {
      lines = readFileSync(f.file, 'utf8').split('\n')
    } catch {}
    const missed = new Set(f.uncovered)
    // Uncovered lines with one line of context, gaps marked, at most 60 lines per file.
    const show = [...new Set(f.uncovered.flatMap((l) => [l - 1, l, l + 1]))].filter((l) => l >= 1 && l <= lines.length).sort((a, b) => a - b)
    const excerpt: string[] = []
    let prev = 0
    for (const l of show.slice(0, 60)) {
      if (prev && l > prev + 1) excerpt.push('        ...')
      excerpt.push(`${missed.has(l) ? '>' : ' '} ${String(l).padStart(5)} | ${lines[l - 1] ?? ''}`)
      prev = l
    }
    if (show.length > 60) excerpt.push(`        ... ${show.length - 60} more lines`)
    return [
      `## ${rel}: lines ${pct(f.lines.covered, f.lines.total)}${f.lines.covered === 0 ? ' (no intent loads this file)' : ''}`,
      fns.length ? `Uncovered functions: ${fns.join(', ')}` : '',
      excerpt.join('\n'),
    ]
      .filter(Boolean)
      .join('\n')
  })
  const more = gaps.length > maxFiles ? `\n\n${gaps.length - maxFiles} more file(s) have uncovered lines.` : ''
  return `${head}\n\nLines marked > never ran.\n\n${blocks.join('\n\n')}${more}\n\nWrite intents that exercise the marked lines through public behavior, then call get_coverage again.`
}

/** Serializes runs: two agent calls must not race on the same run cache. */
let queue = Promise.resolve()
const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = queue.then(fn)
  queue = next.then(
    () => {},
    () => {},
  )
  return next
}

export function createServer(root: string): McpServer {
  // src/index.ts and dist/index.js both sit one level below package.json.
  const { version } = createRequire(import.meta.url)('../package.json') as { version: string }
  const server = new McpServer({ name: 'intended', version })
  const select = (f: Filters): SelectOptions => ({
    root,
    ...(f.grep ? { grep: f.grep } : {}),
    ...(f.tags?.length ? { tags: f.tags } : {}),
    ...(f.files?.length ? { paths: f.files.map((p) => resolve(root, p)) } : {}),
    ...(f.ids?.length ? { ids: f.ids } : {}),
  })

  const runAndReport = (opts: SelectOptions & { failed?: boolean; updateSnapshots?: boolean }) =>
    exclusive(async () => {
      let out = ''
      const reporter = compact({ write: (s) => (out += s), color: false })
      const failures: Array<{ id: string; status: string; rerun?: string; metrics?: Record<string, number> }> = []
      const metrics: Record<string, Record<string, number>> = Object.create(null)
      const { exitCode, summary } = await run(opts, (e: RunEvent) => {
        reporter.onEvent(e)
        if (e.type === 'intent:end' && e.final && e.metrics) metrics[e.id] = e.metrics
        if (e.type === 'intent:end' && e.final && e.status !== 'passed' && e.status !== 'skipped' && e.status !== 'todo')
          failures.push({ id: e.id, status: e.status, ...(e.rerun ? { rerun: e.rerun } : {}), ...(e.metrics ? { metrics: e.metrics } : {}) })
      })
      const { v: _v, type: _t, ...counts } = summary
      const obsolete = summary.snapshots?.obsolete ? `\n${summary.snapshots.obsolete} obsolete snapshot(s): remove them with update_snapshots only if those intents were deleted or changed on purpose.` : ''
      return {
        ...text(out.trim() + (failures.length ? '\n\nUse get_failure with an id above for full context, diff and source.' : '') + obsolete),
        structuredContent: { exitCode, ...counts, failures, ...(Object.keys(metrics).length ? { metrics } : {}) },
      }
    })

  server.registerTool(
    'list_intents',
    {
      title: 'List intents',
      description: 'Discover intents (scenarios) without running them. Returns IDs, titles, tags, steps and source locations.',
      inputSchema: filters,
    },
    async (f) => {
      const result = await list(select(f))
      const intents = result.intents.map((i) => ({ id: i.id, tags: i.tags, mode: i.mode, loc: i.loc, steps: i.steps.map((s) => `${s.keyword} ${s.title}`) }))
      return text(JSON.stringify({ count: intents.length, intents, ...(result.errors.length ? { errors: result.errors } : {}) }, null, 2))
    },
  )

  server.registerTool(
    'run_intents',
    {
      title: 'Run intents',
      description: 'Run intents by exact IDs or filters. Returns a compact report: one line when green; failing steps, diffs, context and rerun commands when red.',
      inputSchema: {
        ids: z.array(z.string()).optional().describe('Exact intent IDs from list_intents'),
        ...filters,
        update_snapshots: z
          .boolean()
          .optional()
          .describe('Accept new snapshot values (like `intended -u`). Only when the changed output is the intended behavior; tell the user which snapshots changed and why.'),
      },
    },
    async (f) => runAndReport({ ...select(f), ...(f.update_snapshots ? { updateSnapshots: true } : {}) }),
  )

  server.registerTool(
    'get_coverage',
    {
      title: 'Find untested code',
      description:
        'Run intents with coverage and return the least covered source files: uncovered functions and the uncovered lines with their source. Use it to decide which intents to write next, then call it again to confirm.',
      inputSchema: {
        ...filters,
        max_files: z.number().int().min(1).max(50).optional().describe('How many of the least covered files to detail (default 5)'),
      },
    },
    async (f) =>
      exclusive(async () => {
        const { summary, coverage = {} } = await run({ ...select(f), coverage: true })
        return text(describeCoverage(root, coverage, summary, f.max_files ?? 5))
      }),
  )

  server.registerTool(
    'rerun_failed',
    { title: 'Rerun failures', description: 'Rerun exactly the intents that failed in the last run.', inputSchema: {} },
    async () => {
      const last = readLastRun(root)
      if (!last) return text('No previous run. Use run_intents first.')
      if (!last.failed.length) return text('The last run had no failures.')
      return runAndReport({ root, failed: true })
    },
  )

  server.registerTool(
    'get_failure',
    {
      title: 'Get failure details',
      description: 'Full diagnosis of one failed intent from the last run: every step, the error with diff, the context snapshot, captured output, a source excerpt and artifacts (small text artifacts such as accessibility snapshots are inlined).',
      inputSchema: { id: z.string().describe('Intent ID from a run report') },
    },
    async ({ id }) => {
      const last = readLastRun(root)
      const record = last?.results[id]
      if (!record) {
        const known = last ? Object.keys(last.results) : []
        return { ...text(`No failure recorded for "${id}" in the last run.${known.length ? ` Failed IDs: ${known.join(', ')}` : ''}`), isError: true }
      }
      const failing = record.steps.find((s) => s.error)
      const error = failing?.error ?? record.end.error
      const artifacts = record.end.artifacts.map((a) => {
        try {
          const small = TEXT_ARTIFACT.has(extname(a.path)) && statSync(a.path).size <= MAX_INLINE
          return small ? { ...a, content: readFileSync(a.path, 'utf8') } : a
        } catch {
          return { ...a, missing: true }
        }
      })
      const detail = {
        id,
        status: record.end.status,
        attempt: record.end.attempt,
        loc: record.end.loc,
        steps: record.steps.map((s) => ({ step: `${s.keyword} ${s.title}`, status: s.status, durationMs: s.durationMs })),
        failingStep: failing ? `${failing.keyword} ${failing.title}` : undefined,
        error,
        source: sourceExcerpt(root, error?.loc ?? record.end.loc),
        context: record.end.context,
        metrics: record.end.metrics,
        output: record.logs.join('') || undefined,
        artifacts,
        rerun: record.end.rerun,
      }
      return text(JSON.stringify(detail, null, 2))
    },
  )

  server.registerTool(
    'get_spec',
    { title: 'Get living spec', description: 'Markdown specification generated from intent and step titles, without running anything.', inputSchema: filters },
    async (f) => text(renderSpec((await list(select(f))).intents)),
  )

  return server
}

/** Starts the server on stdio. Used by `intended mcp` and the `intended-mcp` bin. */
export async function serve(root: string): Promise<void> {
  await createServer(root).connect(new StdioServerTransport())
}
