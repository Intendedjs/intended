import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { inspect } from 'node:util'
import { posixRelative } from './stack.ts'

// Snapshot files are Markdown, one fenced block per snapshot, so they read and diff well in review:
//
//   ## checkout > the receipt #1
//
//   ```
//   { total: 43.2 }
//   ```

/** `test/cart.intent.ts` → `test/__snapshots__/cart.intent.ts.snap.md` */
const snapshotPath = (testFile: string) => join(dirname(testFile), '__snapshots__', `${basename(testFile)}.snap.md`)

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

/**
 * What a worker reports for each `toMatchSnapshot` call. The coordinator does all writes.
 * Inline snapshots carry the call site; `file` is then the test file itself.
 */
export type SnapshotReport = { file: string; key: string; intentId: string; attempt: number; write?: string; inline?: { line: number; column: number } }

type SnapshotCheck = { pass: boolean; message: string; expected?: string; actual?: string }

/** Worker side: compares against the files as they were when the run started. */
export class SnapshotMatcher {
  private files = new Map<string, Map<string, string>>()
  private counters = new Map<string, number>()
  /** Snapshot keys already used, per intent. */
  private seen = new Map<string, Set<string>>()
  private attempts = new Map<string, number>()
  private readonly opts: { update: boolean; ci: boolean; report: (r: SnapshotReport) => void }

  constructor(opts: { update: boolean; ci: boolean; report: (r: SnapshotReport) => void }) {
    this.opts = opts
  }

  /** Call at the start of every attempt: numbering restarts. */
  reset(intentId: string, attempt: number) {
    this.counters.set(intentId, 0)
    this.attempts.set(intentId, attempt)
    this.seen.set(intentId, new Set())
  }

  /** `toMatchInlineSnapshot(stored)`: compares with the literal in the source; writes go back to the call site. */
  matchInline(intent: { id: string }, value: unknown, stored: string | undefined, at: { file: string; line: number; column: number }): SnapshotCheck {
    const actual = serialize(value)
    const where = `${basename(at.file)}:${at.line}:${at.column}`
    const report = (write?: string) =>
      this.opts.report({ file: at.file, key: where, intentId: intent.id, attempt: this.attempts.get(intent.id) ?? 1, inline: { line: at.line, column: at.column }, ...(write !== undefined ? { write } : {}) })
    if (stored === undefined) {
      if (this.opts.ci && !this.opts.update) return { pass: false, message: `inline snapshot at ${where} is empty. CI does not write snapshots: run \`intended -u\` locally and commit the file`, actual }
      report(actual)
      return { pass: true, message: '' }
    }
    const expected = readInline(stored)
    if (expected === actual) return { pass: true, message: '' }
    if (this.opts.update) {
      report(actual)
      return { pass: true, message: '' }
    }
    return { pass: false, message: `inline snapshot at ${where} does not match. If the change is intended, run with -u`, expected, actual }
  }

  match(intent: { id: string; absFile: string }, value: unknown, name?: string): SnapshotCheck {
    const file = snapshotPath(intent.absFile)
    let stored = this.files.get(file)
    if (!stored) this.files.set(file, (stored = read(file)))
    const n = (this.counters.get(intent.id) ?? 0) + 1
    if (name === undefined) this.counters.set(intent.id, n)
    const key = `${intent.id.slice(intent.id.indexOf('::') + 2)} #${name ?? n}`
    const seen = this.seen.get(intent.id) ?? this.seen.set(intent.id, new Set()).get(intent.id)!
    if (seen.has(key)) return { pass: false, message: `snapshot name "${name}" is used twice in this intent` }
    seen.add(key)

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
  const final = new Map(finalAttempts(opts.reports).filter((r) => !r.inline).map((r) => [`${r.file}\0${r.key}`, r]))
  const byFile = Map.groupBy(final.values(), (r) => r.file)
  for (const testFile of opts.testFiles) {
    const file = snapshotPath(testFile)
    const reports = byFile.get(file) ?? []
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

// Inline snapshots live in the test file as a template literal argument:
//
//   expect(cart).toMatchInlineSnapshot(`
//     { total: 43.2 }
//   `)
//
// A multi-line value starts on its own line, indented two spaces past the call's line; the closing backtick sits at the
// call's indentation. Reading undoes exactly that, using the closing line's indentation as the base.

/** The template literal written for a value, for a call on a line indented by `indent`. */
export function renderInline(value: string, indent: string): string {
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${')
  if (!escaped.includes('\n')) return `\`${escaped}\``
  const pad = `${indent}  `
  return `\`\n${escaped.split('\n').map((line) => (line ? pad + line : '')).join('\n')}\n${indent}\``
}

/** The value an inline snapshot literal stands for (the inverse of `renderInline`). */
export function readInline(stored: string): string {
  const text = stored.replace(/\r\n/g, '\n')
  const close = /\n([ \t]*)$/.exec(text)
  if (!text.startsWith('\n') || !close) return text
  const pad = `${close[1]}  `
  return text
    .slice(1, close.index)
    .split('\n')
    .map((line) => (line.startsWith(pad) ? line.slice(pad.length) : line.trim() ? line : ''))
    .join('\n')
}

const INLINE = /toMatchInlineSnapshot|toThrowErrorMatchingInlineSnapshot/g

/**
 * Writes inline snapshot values into a source file. Each edit points at the call (the `toMatchInlineSnapshot` name, as
 * V8 reports it). Edits whose call cannot be found or whose argument is not a plain literal are returned as `failed`.
 */
export function rewriteInline(source: string, edits: { line: number; column: number; value: string }[]): { code: string; failed: { line: number; column: number; reason: string }[]; written: number; updated: number } {
  const lineStarts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1)
  const failed: { line: number; column: number; reason: string }[] = []
  const changes: { start: number; end: number; text: string }[] = []
  // Calls that already held a literal are updates; empty calls are first writes.
  let updated = 0
  for (const e of edits) {
    const fail = (reason: string) => void failed.push({ line: e.line, column: e.column, reason })
    const lineStart = lineStarts[e.line - 1]
    if (lineStart === undefined) {
      fail('the call is no longer there')
      continue
    }
    // V8 points at the method name; after an `await`, the frame may point earlier on the statement.
    INLINE.lastIndex = lineStart + e.column - 1
    const match = INLINE.exec(source)
    if (!match) {
      fail('the call is no longer there')
      continue
    }
    const name = match.index
    let i = name + match[0].length
    while (/\s/.test(source[i] ?? '')) i++
    if (source[i] !== '(') {
      fail(`${match[0]} is not called here`)
      continue
    }
    i++
    while (/\s/.test(source[i] ?? '')) i++
    const start = i
    const quote = source[i]
    if (quote === '`' || quote === "'" || quote === '"') {
      i++
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') i++
        else if (quote === '`' && source[i] === '$' && source[i + 1] === '{') break
        i++
      }
      if (source[i] !== quote) {
        fail('the snapshot is not a plain literal')
        continue
      }
      i++
    } else if (quote !== ')') {
      fail('the snapshot is not a literal')
      continue
    }
    if (quote !== ')') updated++
    const callLine = source.lastIndexOf('\n', name) + 1
    const indent = /^[ \t]*/.exec(source.slice(callLine))![0]
    changes.push({ start, end: i, text: renderInline(e.value, indent) })
  }
  let code = source
  for (const c of changes.sort((a, b) => b.start - a.start)) code = code.slice(0, c.start) + c.text + code.slice(c.end)
  return { code, failed, written: changes.length - updated, updated }
}

type InlineResult = { written: number; updated: number; errors: string[] }

/** Coordinator side: applies inline snapshot writes from final attempts. A call site that got different values is not written. */
export function writeInlineSnapshots(reports: SnapshotReport[], root: string): InlineResult {
  const result: InlineResult = { written: 0, updated: 0, errors: [] }
  const byFile = new Map<string, Map<string, { line: number; column: number; values: Set<string> }>>()
  for (const r of finalAttempts(reports)) {
    if (!r.inline || r.write === undefined) continue
    const sites = byFile.get(r.file) ?? new Map()
    byFile.set(r.file, sites)
    const site = sites.get(r.key) ?? { ...r.inline, values: new Set<string>() }
    sites.set(r.key, site)
    site.values.add(r.write)
  }
  for (const [file, sites] of byFile) {
    const rel = posixRelative(root, file)
    const edits: { line: number; column: number; value: string }[] = []
    for (const site of sites.values()) {
      if (site.values.size > 1) result.errors.push(`inline snapshot at ${rel}:${site.line}:${site.column} got ${site.values.size} different values (a loop or a table?). It was not written: use toMatchSnapshot there`)
      else edits.push({ line: site.line, column: site.column, value: [...site.values][0]! })
    }
    if (!edits.length) continue
    const source = readFileSync(file, 'utf8')
    const { code, failed, written, updated } = rewriteInline(source, edits)
    for (const f of failed) result.errors.push(`inline snapshot at ${rel}:${f.line}:${f.column} was not written: ${f.reason}`)
    result.written += written
    result.updated += updated
    if (code !== source) writeFileSync(file, code)
  }
  return result
}

/** Only an intent's final attempt counts: earlier attempts failed, and their writes must not land. */
function finalAttempts(reports: SnapshotReport[]): SnapshotReport[] {
  const last = new Map<string, number>()
  for (const r of reports) last.set(r.intentId, Math.max(last.get(r.intentId) ?? 0, r.attempt))
  return reports.filter((r) => r.attempt === last.get(r.intentId))
}
