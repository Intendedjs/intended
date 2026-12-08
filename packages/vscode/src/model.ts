// Everything the extension knows about Intended, without VS Code: the test tree from `intended list --json`,
// results from the `--reporter ndjson` event stream, and coverage from LCOV. Unit-tested on its own.
import type { ErrorInfo, IntentMeta, RunEvent } from 'intended'

export type Loc = { file: string; line: number; column: number }
export type NodeKind = 'file' | 'feature' | 'intent' | 'step'

export interface Node {
  id: string
  kind: NodeKind
  label: string
  /** Path relative to the project root, with forward slashes. */
  file: string
  loc?: Loc
  tags: string[]
  /** The intent ID this node runs: itself for intents, its intent for steps. Undefined for files and features. */
  intentId?: string
  children: Node[]
}

/** `account.intent.ts:15:1` → `{ file, line: 15, column: 1 }` (1-based, as printed). */
export function parseLoc(loc: string | undefined): Loc | undefined {
  const m = loc && /^(.*):(\d+):(\d+)$/.exec(loc)
  return m ? { file: m[1]!, line: Number(m[2]), column: Number(m[3]) } : undefined
}

export const stepId = (intentId: string, index: number) => `${intentId}::step:${index}`

/** Files → nested features → intents → steps, in declaration order. */
export function buildTree(intents: IntentMeta[]): Node[] {
  const files = new Map<string, Node>()
  const nodes = new Map<string, Node>()
  for (const intent of intents) {
    let parent = files.get(intent.file)
    if (!parent) {
      parent = { id: intent.file, kind: 'file', label: intent.file.split('/').at(-1)!, file: intent.file, tags: [], children: [] }
      files.set(intent.file, parent)
    }
    const path: string[] = []
    for (const [depth, feature] of intent.features.entries()) {
      path.push(feature)
      const id = `${intent.file}::${path.join(' > ')}`
      let node = nodes.get(id)
      if (!node) {
        // Older CLIs do not report where a feature is declared; its first intent is the next best place.
        node = { id, kind: 'feature', label: feature, file: intent.file, ...locOf(intent.featureLocs?.[depth] ?? intent.loc), tags: [], children: [] }
        nodes.set(id, node)
        parent.children.push(node)
      }
      parent = node
    }
    parent.children.push({
      id: intent.id,
      kind: 'intent',
      label: intent.title,
      file: intent.file,
      ...locOf(intent.loc),
      tags: intent.tags,
      intentId: intent.id,
      children: intent.steps.map((s, i) => ({
        id: stepId(intent.id, i),
        kind: 'step' as const,
        label: `${s.keyword} ${s.title}`,
        file: intent.file,
        ...locOf(s.loc),
        tags: [],
        intentId: intent.id,
        children: [],
      })),
    })
  }
  return [...files.values()]
}

const locOf = (loc: string | undefined) => {
  const l = parseLoc(loc)
  return l ? { loc: l } : {}
}

/** Every intent ID at or below these nodes. */
export function intentIds(nodes: Iterable<Node>): string[] {
  const out = new Set<string>()
  const walk = (n: Node) => {
    if (n.intentId) out.add(n.intentId)
    else n.children.forEach(walk)
  }
  for (const n of nodes) walk(n)
  return [...out]
}

export type Outcome = 'passed' | 'failed' | 'errored' | 'skipped'

export interface Message {
  message: string
  expected?: string
  actual?: string
  loc?: Loc
  stack?: string
}

/** What the editor should show, one update per affected tree node. */
export type Update =
  | { type: 'started'; id: string }
  | { type: 'result'; id: string; outcome: Outcome; durationMs: number; messages: Message[] }
  | { type: 'output'; id?: string; text: string }
  | { type: 'error'; file?: string; message: string }

const OUTCOME: Record<string, Outcome> = {
  passed: 'passed',
  flaky: 'passed',
  failed: 'failed',
  timeout: 'errored',
  crashed: 'errored',
  blocked: 'skipped',
  skipped: 'skipped',
  todo: 'skipped',
}

function message(e: ErrorInfo): Message {
  const loc = parseLoc(e.loc)
  return {
    message: e.name && e.name !== 'AssertionError' ? `${e.name}: ${e.message}` : e.message,
    ...(e.expected !== undefined ? { expected: e.expected } : {}),
    ...(e.actual !== undefined ? { actual: e.actual } : {}),
    ...(loc ? { loc } : {}),
    ...(e.stack ? { stack: e.stack } : {}),
  }
}

/** Translates one run event. Earlier attempts of a retried intent are not results: only the final attempt counts. */
export function toUpdates(e: RunEvent): Update[] {
  switch (e.type) {
    case 'intent:start':
      return [{ type: 'started', id: e.id }]
    case 'step:end':
      return [{ type: 'result', id: stepId(e.id, e.index), outcome: OUTCOME[e.status]!, durationMs: e.durationMs, messages: e.error ? [message(e.error)] : [] }]
    case 'intent:end': {
      if (!e.final) return []
      const messages = e.error ? [message(e.error)] : []
      const note = e.status === 'flaky' ? [{ type: 'output' as const, id: e.id, text: `flaky: passed on attempt ${e.attempt}\n` }] : []
      return [...note, { type: 'result', id: e.id, outcome: OUTCOME[e.status]!, durationMs: e.durationMs, messages }]
    }
    case 'log':
      return [{ type: 'output', ...(e.id ? { id: e.id } : {}), text: e.text }]
    case 'run:error':
      return [{ type: 'error', ...(e.file ? { file: e.file } : {}), message: e.stack ? `${e.message}\n${e.stack}` : e.message }]
    default:
      return []
  }
}

/** Splits a byte stream into complete NDJSON events; keeps the partial last line for the next chunk. */
export function ndjsonParser(onEvent: (e: RunEvent) => void): (chunk: string) => void {
  let buffer = ''
  return (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      if (!line.trim()) continue
      try {
        onEvent(JSON.parse(line) as RunEvent)
      } catch {
        // Not an event (a stray write to stdout); the CLI keeps those on stderr, but never crash on one.
      }
    }
  }
}

export interface FileCoverage {
  file: string
  lines: Array<{ line: number; count: number }>
  functions: Array<{ name: string; line: number; count: number }>
  branches: Array<{ line: number; count: number }>
}

/** Parses LCOV (as written by `intended --coverage`). Paths are kept as written. */
export function parseLcov(text: string): FileCoverage[] {
  const out: FileCoverage[] = []
  let cur: FileCoverage | undefined
  const fnLine = new Map<string, number>()
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const [key, value = ''] = [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)]
    if (line.startsWith('SF:')) {
      cur = { file: value, lines: [], functions: [], branches: [] }
      fnLine.clear()
    } else if (line === 'end_of_record') {
      if (cur) out.push(cur)
      cur = undefined
    } else if (!cur) continue
    else if (key === 'DA') {
      const [l, n] = value.split(',')
      cur.lines.push({ line: Number(l), count: Number(n) })
    } else if (key === 'FN') {
      const comma = value.indexOf(',')
      fnLine.set(value.slice(comma + 1), Number(value.slice(0, comma)))
    } else if (key === 'FNDA') {
      const comma = value.indexOf(',')
      const name = value.slice(comma + 1)
      cur.functions.push({ name, line: fnLine.get(name) ?? 1, count: Number(value.slice(0, comma)) })
    } else if (key === 'BRDA') {
      const [l, , , taken] = value.split(',')
      cur.branches.push({ line: Number(l), count: taken === '-' ? 0 : Number(taken) })
    }
  }
  return out
}
