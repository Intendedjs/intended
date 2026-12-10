import { readFileSync } from 'node:fs'
import { Session } from 'node:inspector/promises'
import { jsxSources, transformJsx } from './jsx.ts'
import { stripQuietly } from './resolve.ts'
import { dirname, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findFiles } from './config.ts'
import { posixRelative } from './stack.ts'

/**
 * Per absolute file: hit counts by line, by branch (`line:start-end`, a V8 block) and by function (`line:name`).
 * Structured-clone safe, so workers can send it to the coordinator.
 */
export type FileCoverage = { lines: Record<number, number>; branches: Record<string, number>; functions: Record<string, number> }
export type Coverage = Record<string, FileCoverage>

export interface CoverageConfig {
  /** Source files to report, loaded or not. Default: every JS/TS file under the root. */
  include?: string[]
  /** Added to the defaults: node_modules, dist, build, coverage, .intended, intent files, `*.d.ts`, config files. */
  exclude?: string[]
}

type Range = { startOffset: number; endOffset: number; count: number }
type FunctionCoverage = { functionName: string; ranges: Range[]; isBlockCoverage: boolean }
type ScriptCoverage = { url: string; functions: FunctionCoverage[] }
/** V8's ranges per file, merged across copies of the file, workers and processes; summarized once, by `fromRaw`. */
export type RawCoverage = Record<string, FunctionCoverage[]>

const FRAMEWORK_DIR = dirname(fileURLToPath(import.meta.url)) + sep
const DEFAULT_INCLUDE = ['**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}']
const DEFAULT_EXCLUDE = ['**/*.intent.*', '**/*.test-d.ts', '**/*.d.ts', '**/*.d.mts', '**/intended.config.*', '**/__snapshots__/**']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.intended', '.git'])

let session: Session | undefined

/** Starts V8 precise coverage for this thread or process. Call before importing test files. */
export async function startCoverage(): Promise<void> {
  session = new Session()
  session.connect()
  await session.post('Profiler.enable')
  await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
}

/** Ranges of the files under `root` executed so far in this thread or process (filtered by the coordinator). */
export async function takeCoverage(root: string): Promise<RawCoverage> {
  if (!session) return {}
  const { result } = (await session.post('Profiler.takePreciseCoverage')) as { result: ScriptCoverage[] }
  const out: RawCoverage = {}
  const prefix = root.endsWith(sep) ? root : root + sep
  for (const script of result) {
    const file = script.url.startsWith('file://') ? pathOf(script.url) : isAbsolute(script.url) ? script.url : undefined
    if (!file || !file.startsWith(prefix) || file.startsWith(FRAMEWORK_DIR) || file.includes(`${sep}node_modules${sep}`)) continue
    const jsx = jsxSources.get(file)
    const functions = jsx ? originalRanges(readFileSync(file, 'utf8'), jsx, script.functions) : script.functions
    // A mockImport generation is another copy of the same file.
    out[file] = out[file] ? mergeFunctions(out[file], functions) : functions
  }
  return out
}

export function mergeRaw(a: RawCoverage, b: RawCoverage): RawCoverage {
  const out = { ...a }
  for (const [file, functions] of Object.entries(b)) out[file] = out[file] ? mergeFunctions(out[file], functions) : functions
  return out
}

/** Line, branch and function counts from merged ranges. Files that can no longer be read are left out. */
export function fromRaw(raw: RawCoverage): Coverage {
  const out: Coverage = {}
  for (const [file, functions] of Object.entries(raw)) {
    let source: string
    try {
      source = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    out[file] = fileCoverage(source, functions, ran(file, source))
  }
  return out
}

/**
 * Two runs of the same source: every range either reported, each counted as the sum of what both runs counted there.
 * V8 leaves out a block whose count equals its parent's, so a run's count for a range is its innermost range around it.
 * Summing per key instead would count the block one run skipped and the other did not report as never run.
 */
function mergeFunctions(a: FunctionCoverage[], b: FunctionCoverage[]): FunctionCoverage[] {
  // ponytail: a linear scan per range, quadratic in a file's ranges; index by offset if huge files make it slow.
  const countIn = (functions: FunctionCoverage[]) => {
    const ranges = functions.flatMap((f) => f.ranges)
    return (r: Range) => {
      let best: Range | undefined
      for (const c of ranges) {
        if (c.startOffset <= r.startOffset && c.endOffset >= r.endOffset && (!best || c.endOffset - c.startOffset < best.endOffset - best.startOffset)) best = c
      }
      return best?.count ?? 0
    }
  }
  const [inA, inB] = [countIn(a), countIn(b)]
  const merged = new Map<string, FunctionCoverage>()
  for (const f of [...a, ...b]) {
    const own = f.ranges[0]
    if (!own) continue
    const key = `${own.startOffset}-${own.endOffset}:${f.functionName}`
    let m = merged.get(key)
    if (!m) merged.set(key, (m = { functionName: f.functionName, isBlockCoverage: false, ranges: [] }))
    m.isBlockCoverage ||= f.isBlockCoverage
    for (const r of f.ranges) {
      if (!m.ranges.some((x) => x.startOffset === r.startOffset && x.endOffset === r.endOffset)) m.ranges.push({ startOffset: r.startOffset, endOffset: r.endOffset, count: 0 })
    }
  }
  for (const f of merged.values()) for (const r of f.ranges) r.count = inA(r) + inB(r)
  return [...merged.values()]
}

/** A file URL's path, or undefined for one that names no file on this system, which a loader hook may make. */
function pathOf(url: string): string | undefined {
  try {
    return fileURLToPath(url)
  } catch {
    return undefined
  }
}

/** The text V8 ran: for .ts, types replaced by spaces, so offsets and lines match the original file. */
function ran(file: string, source: string): string {
  if (/\.[jt]sx$/.test(file)) {
    const transformed = transformJsx(file, source)
    const lines = new Set<number>()
    for (const [line, text] of transformed.source.split('\n').entries()) {
      if (text.startsWith('//# sourceMappingURL=')) continue
      for (let column = 0; column < text.length; column++) {
        const entry = transformed.map.findEntry(line, column)
        if ('originalLine' in entry) lines.add(entry.originalLine)
      }
    }
    return source.split('\n').map((text, line) => lines.has(line) ? text : '').join('\n')
  }
  if (!/\.[cm]?tsx?$/.test(file)) return source
  try {
    return stripQuietly(source)
  } catch {
    return source
  }
}

/** Convert JSX offsets before merging generations or workers, which may have loaded different copies. */
function originalRanges(source: string, generated: ReturnType<typeof transformJsx>, functions: FunctionCoverage[]): FunctionCoverage[] {
  const starts = (text: string) => {
    const out = [0]
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') out.push(i + 1)
    return out
  }
  const original = starts(source)
  const emitted = starts(generated.source)
  const lineOf = lineIndex(generated.source)
  const offset = (at: number) => {
    const line = lineOf(at) - 1
    const entry = generated.map.findEntry(line, at - emitted[line]!)
    return 'originalLine' in entry ? original[entry.originalLine]! + entry.originalColumn : undefined
  }
  return functions.flatMap(f => {
    const ranges = f.ranges.flatMap((range, i) => {
      const root = i === 0 && range.startOffset === 0 && !f.functionName
      const startOffset = root ? 0 : offset(range.startOffset)
      const endOffset = root ? source.length : offset(range.endOffset)
      return startOffset !== undefined && endOffset !== undefined && endOffset > startOffset ? [{ ...range, startOffset, endOffset }] : []
    })
    return ranges.length ? [{ ...f, ranges }] : []
  })
}

/** Offset → 1-based line. */
function lineIndex(source: string): (offset: number) => number {
  const starts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1)
  return (offset) => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid]! <= offset) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
}

/** Code lines: not blank, not comment-only, not type-only (blank in the text V8 ran). */
function codeLines(source: string, executed: string): number[] {
  const ranLines = executed.split('\n')
  return source.split('\n').flatMap((text, i) => {
    const trimmed = text.trim()
    return !trimmed || !ranLines[i]?.trim() || /^(\/\/|\/\*|\*)/.test(trimmed) ? [] : [i + 1]
  })
}

/**
 * Lines: the innermost V8 range containing the line's first character decides its count.
 * Functions: each function's own range (a module's top-level code is not a function).
 * Branches: each function plus every block range V8 reports inside it, as c8 counts them.
 */
function fileCoverage(source: string, functions: FunctionCoverage[], executed = source): FileCoverage {
  const lineOf = lineIndex(source)
  const sorted = functions.flatMap((f) => f.ranges).sort((a, b) => b.endOffset - b.startOffset - (a.endOffset - a.startOffset))
  const firstChar: number[] = []
  let start = 0
  for (const text of source.split('\n')) {
    firstChar.push(start + text.length - text.trimStart().length)
    start += text.length + 1
  }
  const lines: Record<number, number> = {}
  for (const line of codeLines(source, executed)) {
    const offset = firstChar[line - 1]!
    let count: number | undefined
    for (const r of sorted) if (offset >= r.startOffset && offset < r.endOffset) count = r.count
    if (count !== undefined) lines[line] = count
  }
  const fns: Record<string, number> = {}
  const branches: Record<string, number> = {}
  for (const f of functions) {
    const [own, ...blocks] = f.ranges
    if (!own) continue
    const branch = (r: Range) => (branches[`${lineOf(r.startOffset)}:${r.startOffset}-${r.endOffset}`] = r.count)
    if (own.startOffset !== 0 || f.functionName) {
      const key = `${lineOf(own.startOffset)}:${f.functionName || '(anonymous)'}`
      fns[key] = (fns[key] ?? 0) + own.count
      // V8 omits blocks whose count equals their parent's, so taken paths are only visible through the function itself.
      branch(own)
    }
    if (f.isBlockCoverage) blocks.forEach(branch)
  }
  return { lines, branches, functions: fns }
}

/** Sums hit counts; a line, branch or function counts when any worker ran it. */
/**
 * Keeps only the configured source files and adds the ones no intent loaded, every code line at 0,
 * so an untested file lowers the total instead of disappearing.
 */
export async function completeCoverage(coverage: Coverage, root: string, testFiles: string[], config: CoverageConfig = {}): Promise<Coverage> {
  const tests = new Set(testFiles)
  const included = (await findFiles(root, config.include ?? DEFAULT_INCLUDE, [...DEFAULT_EXCLUDE, ...(config.exclude ?? [])], SKIP_DIRS)).filter((f) => !tests.has(f) && !f.startsWith(FRAMEWORK_DIR))
  const out: Coverage = {}
  for (const file of included) {
    if (coverage[file]) {
      out[file] = coverage[file]
      continue
    }
    let source: string
    try {
      source = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const lines = Object.fromEntries(codeLines(source, ran(file, source)).map((l) => [l, 0]))
    if (Object.keys(lines).length) out[file] = { lines, branches: {}, functions: {} }
  }
  return out
}

type Totals = { total: number; covered: number }
export type CoverageSummary = {
  files: Array<{ file: string; lines: Totals; branches: Totals; functions: Totals; uncovered: number[] }>
  lines: Totals
  branches: Totals
  functions: Totals
  /** Line coverage percentage, used by `--coverage-min`. */
  pct: number
}

const totals = (hits: Record<string | number, number>): Totals => {
  const values = Object.values(hits)
  return { total: values.length, covered: values.filter((c) => c > 0).length }
}
const add = (a: Totals, b: Totals): Totals => ({ total: a.total + b.total, covered: a.covered + b.covered })
const percent = (t: Totals) => (t.total ? (t.covered / t.total) * 100 : 100)

export function summarize(coverage: Coverage): CoverageSummary {
  const files = Object.entries(coverage)
    .map(([file, c]) => ({
      file,
      lines: totals(c.lines),
      branches: totals(c.branches),
      functions: totals(c.functions),
      uncovered: Object.entries(c.lines).filter(([, n]) => n === 0).map(([l]) => Number(l)).sort((x, y) => x - y),
    }))
    .sort((x, y) => x.file.localeCompare(y.file))
  const zero: Totals = { total: 0, covered: 0 }
  const lines = files.reduce((t, f) => add(t, f.lines), zero)
  return { files, lines, branches: files.reduce((t, f) => add(t, f.branches), zero), functions: files.reduce((t, f) => add(t, f.functions), zero), pct: percent(lines) }
}

/** `3, 5-9, 12`, at most `max` ranges. */
function ranges(lines: number[], max = 8): string {
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    let j = i
    while (lines[j + 1] === lines[j]! + 1) j++
    out.push(i === j ? `${lines[i]}` : `${lines[i]}-${lines[j]}`)
    i = j
  }
  return out.length > max ? `${out.slice(0, max).join(', ')}, …` : out.join(', ')
}

/** Text table: file, line / branch / function coverage, uncovered lines. */
export function renderCoverage(summary: CoverageSummary, root: string): string {
  // Nothing measured (a file no intent loaded has no functions or branches yet): not 100%.
  const pct = (t: Totals) => (t.total ? `${percent(t).toFixed(1)}%` : '-')
  const rows = summary.files.map((f) => [posixRelative(root, f.file), pct(f.lines), pct(f.branches), pct(f.functions), ranges(f.uncovered)] as const)
  const width = Math.max(9, ...rows.map((r) => r[0].length))
  const line = (a: string, b: string, c: string, d: string, e: string) => `${a.padEnd(width)}  ${b.padStart(6)}  ${c.padStart(8)}  ${d.padStart(9)}  ${e}`.trimEnd()
  return [
    '',
    line('coverage', 'lines', 'branches', 'functions', 'uncovered lines'),
    ...rows.map((r) => line(...r)),
    line('all files', pct(summary.lines), pct(summary.branches), pct(summary.functions), ''),
    '',
  ].join('\n')
}

/** LCOV for CI services (Codecov, Coveralls) and editors. */
export function toLcov(coverage: Coverage): string {
  const lineOfKey = (k: string) => Number(k.slice(0, k.indexOf(':')))
  return Object.entries(coverage)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, c]) => {
      const fns = Object.entries(c.functions).sort(([a], [b]) => lineOfKey(a) - lineOfKey(b))
      // LCOV function names must be unique per file: `name`, or `name@line` when it repeats.
      const nameOf = (k: string) => k.slice(k.indexOf(':') + 1)
      const label = (k: string) => (fns.filter(([o]) => nameOf(o) === nameOf(k)).length > 1 ? `${nameOf(k)}@${lineOfKey(k)}` : nameOf(k))
      const brs = Object.entries(c.branches).sort(([a], [b]) => lineOfKey(a) - lineOfKey(b))
      const lines = Object.entries(c.lines).sort(([a], [b]) => Number(a) - Number(b))
      return [
        'TN:',
        `SF:${file}`,
        ...fns.map(([k]) => `FN:${lineOfKey(k)},${label(k)}`),
        ...fns.map(([k, n]) => `FNDA:${n},${label(k)}`),
        `FNF:${fns.length}`,
        `FNH:${fns.filter(([, n]) => n > 0).length}`,
        ...brs.map(([k, n], i) => `BRDA:${lineOfKey(k)},${i},0,${n > 0 ? n : '-'}`),
        `BRF:${brs.length}`,
        `BRH:${brs.filter(([, n]) => n > 0).length}`,
        ...lines.map(([l, n]) => `DA:${l},${n}`),
        `LF:${lines.length}`,
        `LH:${lines.filter(([, n]) => n > 0).length}`,
        'end_of_record',
      ].join('\n')
    })
    .join('\n')
    .concat('\n')
}
