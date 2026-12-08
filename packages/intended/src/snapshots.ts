import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { inspect } from 'node:util'

// Snapshot files are Markdown, one fenced block per snapshot, so they read and diff well in review:
//
//   ## checkout > the receipt #1
//
//   ```
//   { total: 43.2 }
//   ```

/** `test/cart.intent.ts` → `test/__snapshots__/cart.intent.ts.snap.md` */
export const snapshotPath = (testFile: string) => join(dirname(testFile), '__snapshots__', `${basename(testFile)}.snap.md`)

/**
 * Strings are stored as they are (text, HTML, CLI output); everything else through a deterministic `util.inspect`.
 * Strings with `\r` are stored quoted and escaped: Markdown files lose carriage returns (git, editors).
 */
export function serialize(value: unknown): string {
  if (typeof value === 'string' && !value.includes('\r')) return value
  return inspect(value, { depth: Infinity, sorted: true, compact: false, breakLength: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity, colors: false, getters: false })
}

export function parseSnapshots(text: string): Map<string, string> {
  const out = new Map<string, string>()
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const header = /^## (.+)$/.exec(lines[i]!)
    if (!header) continue
    let j = i + 1
    while (j < lines.length && lines[j] === '') j++
    const fence = /^`{3,}$/.exec(lines[j] ?? '')?.[0]
    if (!fence) continue
    const end = lines.indexOf(fence, j + 1)
    if (end === -1) continue
    out.set(header[1]!, lines.slice(j + 1, end).join('\n'))
    i = end
  }
  return out
}

/** Sorted by key (numbers naturally), so parallel runs always write the same file. */
export function renderSnapshots(testFile: string, snapshots: Map<string, string>): string {
  const keys = [...snapshots.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  const blocks = keys.map((key) => {
    const value = snapshots.get(key)!
    // A fence longer than any backtick run inside the value (CommonMark).
    const longest = Math.max(0, ...(value.match(/`+/g) ?? []).map((m) => m.length))
    const fence = '`'.repeat(Math.max(3, longest + 1))
    return `## ${key}\n\n${fence}\n${value}\n${fence}\n`
  })
  return `# Snapshots for \`${basename(testFile)}\`\n\nWritten by Intended. Review changes like code. Update with \`intended -u\`.\n\n${blocks.join('\n')}`
}

const read = (file: string) => (existsSync(file) ? parseSnapshots(readFileSync(file, 'utf8')) : new Map<string, string>())

/** What a worker reports for each `toMatchSnapshot` call. The coordinator does all writes. */
export type SnapshotReport = { file: string; key: string; intentId: string; attempt: number; write?: string }

export type SnapshotCheck = { pass: boolean; message: string; expected?: string; actual?: string }

/** Worker side: compares against the files as they were when the run started. */
export class SnapshotMatcher {
  private files = new Map<string, Map<string, string>>()
  private counters = new Map<string, number>()
  private seen = new Set<string>()
  private attempts = new Map<string, number>()
  private readonly opts: { update: boolean; ci: boolean; report: (r: SnapshotReport) => void }

  constructor(opts: { update: boolean; ci: boolean; report: (r: SnapshotReport) => void }) {
    this.opts = opts
  }

  /** Call at the start of every attempt: numbering restarts. */
  reset(intentId: string, attempt: number) {
    this.counters.set(intentId, 0)
    this.attempts.set(intentId, attempt)
    for (const k of this.seen) if (k.startsWith(`${intentId}\0`)) this.seen.delete(k)
  }

  match(intent: { id: string; absFile: string }, value: unknown, name?: string): SnapshotCheck {
    const file = snapshotPath(intent.absFile)
    let stored = this.files.get(file)
    if (!stored) this.files.set(file, (stored = read(file)))
    const n = (this.counters.get(intent.id) ?? 0) + 1
    if (name === undefined) this.counters.set(intent.id, n)
    const key = `${intent.id.slice(intent.id.indexOf('::') + 2)} #${name ?? n}`
    if (this.seen.has(`${intent.id}\0${key}`)) return { pass: false, message: `snapshot name "${name}" is used twice in this intent` }
    this.seen.add(`${intent.id}\0${key}`)

    const actual = serialize(value)
    const expected = stored.get(key)
    const report = (write?: string) => this.opts.report({ file, key, intentId: intent.id, attempt: this.attempts.get(intent.id) ?? 1, ...(write !== undefined ? { write } : {}) })
    if (expected === undefined) {
      if (this.opts.ci && !this.opts.update) return { pass: false, message: `snapshot "${key}" is missing. CI does not write snapshots: run \`intended -u\` locally and commit ${basename(file)}`, actual }
      report(actual)
      return { pass: true, message: '' }
    }
    if (expected === actual) {
      report()
      return { pass: true, message: '' }
    }
    if (this.opts.update) {
      report(actual)
      return { pass: true, message: '' }
    }
    return { pass: false, message: `snapshot "${key}" does not match. If the change is intended, run with -u`, expected, actual }
  }
}

export type SnapshotSummary = { written: number; updated: number; obsolete: number; removed: number }

/**
 * Coordinator side, after all intents ended: applies writes and finds obsolete snapshots.
 * A snapshot is obsolete when its intent no longer exists, or when its intent passed without checking it.
 */
export function reconcileSnapshots(opts: {
  testFiles: string[]
  /** Intent IDs per absolute test file, from discovery (all of them, not just the selected ones). */
  intentsByFile: Map<string, string[]>
  reports: SnapshotReport[]
  passed: Set<string>
  update: boolean
}): SnapshotSummary {
  const summary: SnapshotSummary = { written: 0, updated: 0, obsolete: 0, removed: 0 }
  // Only an intent's final attempt counts: earlier attempts failed, and their writes must not land.
  const last = new Map<string, number>()
  for (const r of opts.reports) last.set(r.intentId, Math.max(last.get(r.intentId) ?? 0, r.attempt))
  const final = new Map(opts.reports.filter((r) => r.attempt === last.get(r.intentId)).map((r) => [`${r.file}\0${r.key}`, r]))
  for (const testFile of opts.testFiles) {
    const file = snapshotPath(testFile)
    const reports = [...final.values()].filter((r) => r.file === file)
    if (!reports.length && !existsSync(file)) continue
    const stored = read(file)
    const next = new Map(stored)
    for (const r of reports) {
      if (r.write === undefined) continue
      if (!stored.has(r.key)) summary.written++
      else if (stored.get(r.key) !== r.write) summary.updated++
      next.set(r.key, r.write)
    }
    const touched = new Set(reports.map((r) => r.key))
    // Keys are `<intent path> #<n or name>`; a name may contain ` #`, so match on the longest intent path.
    const ids = (opts.intentsByFile.get(testFile) ?? []).sort((a, b) => b.length - a.length)
    for (const key of stored.keys()) {
      if (touched.has(key)) continue
      const id = ids.find((i) => key.startsWith(`${i.slice(i.indexOf('::') + 2)} #`))
      if (id && !opts.passed.has(id)) continue // did not run, or stopped early: cannot tell
      if (!opts.update) summary.obsolete++
      else {
        next.delete(key)
        summary.removed++
      }
    }
    const changed = next.size !== stored.size || [...next].some(([k, v]) => stored.get(k) !== v)
    if (!changed) continue
    if (!next.size) rmSync(file, { force: true })
    else {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, renderSnapshots(testFile, next))
    }
  }
  return summary
}
