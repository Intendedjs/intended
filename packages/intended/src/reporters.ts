import { mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { displayTitle, FAILING, NOTABLE, Tracker, type EventOf, type IntentMeta, type RunEvent, type Status } from './events.ts'
import { escapeXml, renderSnapshot } from './format.ts'
import { html } from './html-report.ts'
import { teamcity as teamcityMessages } from './teamcity.ts'

export interface Reporter {
  onEvent(event: RunEvent): void
  /** Called once after run:end, before the process exits. */
  close?(): void
}

export interface ReporterOptions {
  write: (text: string) => void
  color: boolean
  /** Live progress line (tree, TTY only). */
  live?: boolean
  /** File destination; when set, `write` is not used. */
  output?: string
}

type Paint = (s: string) => string
const palette = (on: boolean) => {
  const c = (code: number): Paint => (on ? (s) => `\x1b[${code}m${s}\x1b[39m` : (s) => s)
  return { red: c(31), green: c(32), yellow: c(33), cyan: c(36), dim: on ? (s: string) => `\x1b[2m${s}\x1b[22m` : (s: string) => s, bold: on ? (s: string) => `\x1b[1m${s}\x1b[22m` : (s: string) => s }
}

const ICON: Record<Status, string> = { passed: '✓', failed: '✗', timeout: '✗', crashed: '✗', blocked: '-', skipped: '○', todo: '□', flaky: '~' }


const line = (loc: string) => Number(/:(\d+):\d+$/.exec(loc)?.[1] ?? 0)

const indent = (text: string, pad: string) => text.split('\n').map((l) => pad + l).join('\n')


export function formatFailure(end: EventOf<'intent:end'>, steps: EventOf<'step:end'>[], logs: string[], color = false): string {
  const p = palette(color)
  const flaky = end.status === 'flaky'
  const head = flaky ? p.yellow(`~ ${end.title}`) : p.red(`✗ ${end.title}`)
  const label = end.status === 'failed' ? '' : ` (${end.status}${flaky ? `, attempt ${end.attempt}` : ''})`
  const out = [`${p.bold(head)}${label}  ${p.dim(end.loc)}`]
  for (const s of steps) {
    const line = `${s.keyword} ${s.title}`
    if (s.status === 'passed') out.push(`  ${p.green('✓')} ${line}`)
    else if (s.status === 'blocked') out.push(p.dim(`  - ${line} (blocked)`))
    else {
      out.push(`  ${p.red('✗')} ${line}${s.status === 'timeout' ? ' (timeout)' : ''}`)
      if (s.error) out.push(formatError(s.error, '      ', p))
    }
  }
  if (end.error && !steps.some((s) => s.error?.message === end.error!.message)) out.push(formatError(end.error, '    ', p))
  if (end.context && Object.keys(end.context).length) out.push(`  context: ${renderSnapshot(end.context)}`)
  for (const a of end.artifacts) out.push(`  ${a.name}: ${relative(process.cwd(), a.path) || a.path}`)
  const text = logs.join('')
  if (text.trim()) {
    const lines = text.trimEnd().split('\n')
    out.push(`  output:${lines.length > 20 ? ` (last 20 of ${lines.length} lines)` : ''}`, indent(lines.slice(-20).join('\n'), '    '))
  }
  if (end.rerun) out.push(`  rerun: ${end.rerun}`)
  return out.join('\n')
}

function formatError(e: NonNullable<EventOf<'step:end'>['error']>, pad: string, p: ReturnType<typeof palette>) {
  const lines = ((e.name ? `${e.name}: ` : '') + e.message).split('\n').map((l) => (l.trim() ? pad + l : ''))
  if (e.ambiguous) lines.push(`${pad}${p.yellow('(ambiguous: several concurrent intents were running)')}`)
  if (e.diff) lines.push(indent(e.diff.split('\n').map((l) => (l.startsWith('-') ? p.green(l) : l.startsWith('+') ? p.red(l) : l)).join('\n'), pad))
  if (e.loc) lines.push(p.dim(`${pad}at ${e.loc}`))
  else {
    const frames = (e.stack ?? '').split('\n').filter((l) => l.trimStart().startsWith('at ')).slice(0, 3)
    if (frames.length) lines.push(p.dim(frames.map((f) => pad + f.trim()).join('\n')))
  }
  return lines.join('\n')
}

function summaryLine(e: EventOf<'run:end'>, p: ReturnType<typeof palette>) {
  const parts = [
    e.failed && p.red(`${e.failed} failed`),
    e.flaky && p.yellow(`${e.flaky} flaky`),
    p.green(`${e.passed} passed`),
    e.skipped && p.dim(`${e.skipped} skipped`),
    e.todo && p.dim(`${e.todo} todo`),
  ].filter(Boolean)
  const s = e.snapshots
  const snaps = s
    ? [s.written && `${s.written} written`, s.updated && `${s.updated} updated`, s.removed && `${s.removed} removed`, s.obsolete && p.yellow(`${s.obsolete} obsolete (run with -u to remove)`)].filter(Boolean)
    : []
  return `${parts.join(', ')} (${e.total}) in ${e.durationMs}ms${snaps.length ? `\nsnapshots: ${snaps.join(', ')}` : ''}`
}

/** Token-efficient: one line when green; only failing intents, with exactly what is needed to fix them, when red. */
export function compact(o: ReporterOptions): Reporter {
  const p = palette(o.color)
  const t = new Tracker()
  return {
    onEvent(e) {
      t.track(e)
      if (e.type === 'run:error') o.write(`${p.red('error')}: ${e.message}\n${e.stack ? indent(e.stack, '  ') + '\n' : ''}`)
      if (e.type === 'intent:end' && e.final && NOTABLE.has(e.status))
        o.write(formatFailure(e, t.steps.get(e.id) ?? [], t.logs.get(e.id) ?? [], o.color) + '\n\n')
      if (e.type === 'run:end') o.write(`${e.status === 'passed' ? p.green('✓ ') : ''}${summaryLine(e, p)}\n`)
    },
  }
}

/** Human default on a TTY: GWT tree grouped by file, live progress, failures expanded at the end. */
export function tree(o: ReporterOptions): Reporter {
  const p = palette(o.color)
  const t = new Tracker()
  const ends: EventOf<'intent:end'>[] = []
  let total = 0
  let done = 0
  const progress = (clear = false) => {
    if (!o.live) return
    o.write(clear ? '\r\x1b[2K' : `\r\x1b[2K${p.dim(`running ${done}/${total}…`)}`)
  }
  return {
    onEvent(e) {
      t.track(e)
      if (e.type === 'run:start') total = e.total
      if (e.type === 'run:error') {
        progress(true)
        o.write(`${p.red('error')}: ${e.message}\n`)
      }
      if (e.type === 'intent:end' && e.final) {
        ends.push(e)
        done++
        progress()
      }
      if (e.type !== 'run:end') return
      progress(true)
      const byFile = Map.groupBy(ends, (x) => x.file)
      for (const [file, items] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
        o.write(`${p.bold(file)}\n`)
        for (const end of items.sort((a, b) => line(a.loc) - line(b.loc) || (a.id < b.id ? -1 : 1))) {
          const color = FAILING.has(end.status) ? p.red : end.status === 'flaky' ? p.yellow : end.status === 'passed' ? p.green : p.dim
          const title = displayTitle(end.id)
          const notRun = end.status === 'skipped' || end.status === 'todo'
          o.write(`  ${color(ICON[end.status])} ${title}${notRun ? p.dim(` (${end.status})`) : ` ${p.dim(`${end.durationMs}ms`)}`}\n`)
          const steps = t.steps.get(end.id) ?? []
          const singleStep = steps.length === 1 && steps[0]!.title === end.title
          for (const s of singleStep ? [] : steps) {
            const sc = s.status === 'passed' || s.status === 'blocked' ? p.dim : p.red
            o.write(sc(`      ${s.keyword} ${s.title}${s.status === 'blocked' ? ' (blocked)' : ''}`) + '\n')
          }
        }
      }
      const bad = ends.filter((x) => NOTABLE.has(x.status))
      if (bad.length) {
        o.write(`\n${p.bold('Failures')}\n\n`)
        for (const end of bad) o.write(formatFailure(end, t.steps.get(end.id) ?? [], t.logs.get(end.id) ?? [], o.color) + '\n\n')
      } else o.write('\n')
      o.write(summaryLine(e, p) + '\n')
    },
  }
}

function toFile(path: string | undefined, write: (s: string) => void) {
  if (!path) return { write, flush: () => {} }
  const chunks: string[] = []
  return {
    write: (s: string) => void chunks.push(s),
    flush: () => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, chunks.join(''))
    },
  }
}

/** To a file, each event is appended as it happens, so editors and dashboards can follow a run live. */
export function ndjson(o: ReporterOptions): Reporter {
  const path = o.output
  if (!path) return { onEvent: (e) => o.write(JSON.stringify(e) + '\n') }
  mkdirSync(dirname(path), { recursive: true })
  // One descriptor for the whole run; each event is still written (and visible to followers) as it happens.
  const fd = openSync(path, 'w')
  return { onEvent: (e) => void writeSync(fd, JSON.stringify(e) + '\n') }
}

const xml = (s: string) => escapeXml(stripVTControlCharacters(s))

export function junit(o: ReporterOptions): Reporter {
  const out = toFile(o.output, o.write)
  const t = new Tracker()
  const ends: EventOf<'intent:end'>[] = []
  return {
    onEvent(e) {
      t.track(e)
      if (e.type === 'intent:end' && e.final) ends.push(e)
      if (e.type !== 'run:end') return
      const suites = [...Map.groupBy(ends, (x) => x.file)].sort(([a], [b]) => (a < b ? -1 : 1))
      const body = suites.map(([file, items]) => {
        const failures = items.filter((i) => FAILING.has(i.status)).length
        const skipped = items.filter((i) => i.status === 'skipped' || i.status === 'todo').length
        const time = items.reduce((s, i) => s + i.durationMs, 0) / 1000
        const cases = items.map((i) => {
          const name = xml(i.id.split('::').slice(1).join('::'))
          const open = `    <testcase classname="${xml(file)}" name="${name}" time="${(i.durationMs / 1000).toFixed(3)}"`
          const properties = i.metrics ? `\n      <properties>\n${Object.entries(i.metrics).map(([name, value]) => `        <property name="${xml(name)}" value="${value}"/>`).join('\n')}\n      </properties>` : ''
          if (FAILING.has(i.status)) {
            const detail = formatFailure(i, t.steps.get(i.id) ?? [], t.logs.get(i.id) ?? [])
            return `${open}>${properties}\n      <failure message="${xml(i.error?.message ?? i.status)}" type="${i.status}">${xml(detail)}</failure>\n    </testcase>`
          }
          if (i.status === 'skipped' || i.status === 'todo') return `${open}>${properties}\n      <skipped message="${i.status}"/>\n    </testcase>`
          return properties ? `${open}>${properties}\n    </testcase>` : `${open}/>`
        })
        return `  <testsuite name="${xml(file)}" tests="${items.length}" failures="${failures}" skipped="${skipped}" time="${time.toFixed(3)}">\n${cases.join('\n')}\n  </testsuite>`
      })
      out.write(`<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="intended" tests="${e.total}" failures="${e.failed}" time="${(e.durationMs / 1000).toFixed(3)}">\n${body.join('\n')}\n</testsuites>\n`)
    },
    close: out.flush,
  }
}

/** TeamCity service messages for JetBrains IDEs and TeamCity CI. Streams to stdout; with a file, written at the end. */
export function teamcity(o: ReporterOptions): Reporter {
  const out = toFile(o.output, o.write)
  return { ...teamcityMessages(out.write), close: out.flush }
}

export const REPORTERS = { compact, tree, ndjson, junit, html, teamcity } satisfies Record<string, (o: ReporterOptions) => Reporter>
export type ReporterName = keyof typeof REPORTERS

/** Living documentation from discovery alone. */
export function renderSpec(intents: IntentMeta[], format: 'md' | 'text' = 'md'): string {
  const out: string[] = format === 'md' ? ['# Specification', ''] : []
  for (const [file, items] of Map.groupBy(intents, (i) => i.file)) {
    out.push(format === 'md' ? `## ${file}` : file, '')
    let lastFeatures = ''
    // Intents outside any feature first, so a feature heading never swallows them.
    for (const i of items.toSorted((a, b) => Number(a.features.length > 0) - Number(b.features.length > 0))) {
      const features = i.features.join(' › ')
      if (features && features !== lastFeatures) out.push('', format === 'md' ? `### ${features}` : `  ${features}`, '')
      lastFeatures = features
      const tags = i.tags.length ? ` (${i.tags.map((t) => `#${t}`).join(' ')})` : ''
      const mode = i.mode === 'todo' ? ' (todo)' : i.mode === 'skip' ? ' (skipped)' : ''
      out.push(format === 'md' ? `- **${i.title}**${mode}${tags}` : `  ${i.title}${mode}${tags}`)
      const singleStep = i.steps.length === 1 && i.steps[0]!.title === i.title
      for (const s of singleStep ? [] : i.steps) out.push(format === 'md' ? `  - ${s.keyword} ${s.title}` : `    ${s.keyword} ${s.title}`)
    }
    out.push('')
  }
  return out.join('\n')
}
