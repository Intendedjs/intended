// Everything the extension knows about Intended, without VS Code: the test tree from `intended list --json`,
// results from the `--reporter ndjson` event stream, and coverage from LCOV. Unit-tested on its own.
import type { Artifact, ErrorInfo, IntentMeta, RunEvent, Status } from 'intended'

export type Loc = { file: string; line: number; column: number }
export type NodeKind = 'folder' | 'file' | 'feature' | 'intent' | 'group' | 'step'

export interface Node {
  id: string
  kind: NodeKind
  label: string
  /** Shown after the label, dimmed. */
  description?: string
  /** Path relative to the project root, with forward slashes: where the node is written, which for shared steps and tests is not the intent file. */
  file: string
  loc?: Loc
  tags: string[]
  /** The intent ID this node runs: itself for intents, its intent for groups and steps. Undefined for folders, files and features. */
  intentId?: string
  /** Why a file could not be loaded. */
  error?: string
  children: Node[]
}

/** `account.intent.ts:15:1` → `{ file, line: 15, column: 1 }` (1-based, as printed). */
export function parseLoc(loc: string | undefined): Loc | undefined {
  const m = loc && /^(.*):(\d+):(\d+)$/.exec(loc)
  return m ? { file: m[1]!, line: Number(m[2]), column: Number(m[3]) } : undefined
}

export const stepId = (intentId: string, index: number) => `${intentId}::step:${index}`
export const groupId = (intentId: string, firstStep: number) => `${intentId}::group:${firstStep}`

const fileNode = (file: string): Node => ({ id: file, kind: 'file', label: file.split('/').at(-1)!, file, tags: [], children: [] })

/**
 * Folders → files → nested features → intents → steps. Folders and files are sorted by name, folders first; features,
 * intents and steps keep their declaration order. A file that failed to load is a file node with its `error`.
 */
export function buildTree(intents: IntentMeta[], loadErrors: Array<{ file: string; message: string }> = []): Node[] {
  const files = new Map<string, Node>()
  const nodes = new Map<string, Node>()
  for (const intent of intents) {
    let parent = files.get(intent.file)
    if (!parent) {
      parent = fileNode(intent.file)
      files.set(intent.file, parent)
    }
    const path: string[] = []
    for (const [depth, feature] of intent.features.entries()) {
      path.push(feature)
      const id = `${intent.file}::${path.join(' > ')}`
      let node = nodes.get(id)
      if (!node) {
        // Older CLIs do not report where a feature is declared; its first intent is the next best place.
        node = { id, kind: 'feature', label: feature, ...at(intent.featureLocs?.[depth] ?? intent.loc, intent.file), tags: [], children: [] }
        nodes.set(id, node)
        parent.children.push(node)
      }
      parent = node
    }
    const children: Node[] = []
    let group: Node | undefined
    intent.steps.forEach((s, i) => {
      // Consecutive steps from one `steps()` group sit under a node for the group, where it was added.
      if (s.group && !(group && i > 0 && intent.steps[i - 1]!.group?.title === s.group.title && intent.steps[i - 1]!.group?.loc === s.group.loc)) {
        group = { id: groupId(intent.id, i), kind: 'group', label: `${s.keyword} ${s.group.title}`, ...at(s.group.loc, intent.file), tags: [], intentId: intent.id, children: [] }
        children.push(group)
      } else if (!s.group) group = undefined
      // Inside its group, the first step reads as written there (`given a customer`), not as added (`and ...`).
      const keyword = group && !group.children.length ? s.kind : s.keyword
      const step: Node = { id: stepId(intent.id, i), kind: 'step', label: `${keyword} ${s.title}`, ...at(s.loc, intent.file), tags: [], intentId: intent.id, children: [] }
      ;(group ? group.children : children).push(step)
    })
    parent.children.push({ id: intent.id, kind: 'intent', label: intent.title, ...at(intent.loc, intent.file), tags: intent.tags, intentId: intent.id, children })
  }
  for (const e of loadErrors) files.set(e.file, { ...fileNode(e.file), error: e.message })
  return inFolders([...files.values()])
}

/** Puts each file under a node per folder of its path (`e2e` › `auth` › `login.intent.ts`), as on disk. */
function inFolders(files: Node[]): Node[] {
  const top: Node[] = []
  const folders = new Map<string, Node>()
  for (const file of files) {
    const parts = file.file.split('/')
    let siblings = top
    for (let i = 1; i < parts.length; i++) {
      const id = parts.slice(0, i).join('/')
      let folder = folders.get(id)
      if (!folder) {
        folder = { id, kind: 'folder', label: parts[i - 1]!, file: id, tags: [], children: [] }
        folders.set(id, folder)
        siblings.push(folder)
      }
      siblings = folder.children
    }
    siblings.push(file)
  }
  const sort = (level: Node[]) =>
    level.sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
  sort(top)
  for (const folder of folders.values()) sort(folder.children)
  return top
}

/** A node's file and position: where it is written, falling back to the intent file. */
const at = (loc: string | undefined, fallback: string) => {
  const l = parseLoc(loc)
  return l ? { file: l.file, loc: l } : { file: fallback }
}

const WORST: Outcome[] = ['errored', 'failed', 'skipped', 'passed']

/**
 * Results for group nodes: once every step of a group has a result, the group gets the worst of them and their total
 * time. Feed it every update of a run; it returns the extra updates. A retried intent reports again; the last one wins.
 */
export function groupResults(nodes: Iterable<Node>): (u: Update) => Update[] {
  const groupOf = new Map<string, Node>()
  const walk = (n: Node) => {
    if (n.kind === 'group') for (const c of n.children) groupOf.set(c.id, n)
    n.children.forEach(walk)
  }
  for (const n of nodes) walk(n)
  const seen = new Map<string, Map<string, { outcome: Outcome; durationMs: number }>>()
  return (u) => {
    const group = u.type === 'result' ? groupOf.get(u.id) : undefined
    if (!group || u.type !== 'result') return []
    const results = seen.get(group.id) ?? new Map()
    seen.set(group.id, results)
    results.set(u.id, { outcome: u.outcome, durationMs: u.durationMs })
    if (results.size < group.children.length) return []
    const all = [...results.values()]
    const outcome = WORST.find((o) => all.some((r) => r.outcome === o))!
    return [{ type: 'result', id: group.id, outcome, durationMs: all.reduce((sum, r) => sum + r.durationMs, 0), messages: [] }]
  }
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

// The Intended explorer: the same intents seen by feature and by shared steps, and the results of the last run.

/** Every intent node in a tree from `buildTree`, by intent ID. */
function intentNodes(nodes: Node[], out = new Map<string, Node>()): Map<string, Node> {
  for (const n of nodes) {
    if (n.kind === 'intent') out.set(n.id, n)
    else intentNodes(n.children, out)
  }
  return out
}

/**
 * Features → nested features → intents (with their steps), across files: a feature declared in two files is one node.
 * Intents outside any feature come last, under "No feature". Declaration order throughout.
 */
export function featureTree(intents: IntentMeta[]): Node[] {
  const byId = intentNodes(buildTree(intents))
  const top: Node[] = []
  const features = new Map<string, Node>()
  const loose: Node[] = []
  for (const intent of intents) {
    if (!intent.features.length) {
      loose.push(byId.get(intent.id)!)
      continue
    }
    let siblings = top
    intent.features.forEach((name, depth) => {
      const path = intent.features.slice(0, depth + 1).join(' > ')
      let feature = features.get(path)
      if (!feature) {
        feature = { id: `feature:${path}`, kind: 'feature', label: name, ...at(intent.featureLocs?.[depth] ?? intent.loc, intent.file), tags: [], children: [] }
        features.set(path, feature)
        siblings.push(feature)
      }
      siblings = feature.children
    })
    siblings.push(byId.get(intent.id)!)
  }
  if (loose.length) top.push({ id: 'feature:', kind: 'feature', label: 'No feature', file: '', tags: [], children: loose })
  return top
}

/** Every tag, sorted. */
export const allTags = (intents: IntentMeta[]) => [...new Set(intents.flatMap((i) => i.tags))].sort()

/** Only the intents with `tag`, and the features and folders that still hold one. */
export function withTag(nodes: Node[], tag: string): Node[] {
  return nodes.flatMap((n) => {
    if (n.kind === 'intent') return n.tags.includes(tag) ? [n] : []
    const children = withTag(n.children, tag)
    return children.length ? [{ ...n, children }] : []
  })
}

/**
 * The shared steps library: one node per `steps()` group, where it is defined, with a node per use: the intent, opening
 * where the group is added, holding the group's steps as they ran there. A parameterized group (`aShopper('pro')`) is
 * one group; a use shows its own title when it differs. Sorted by file and line.
 */
export function stepsLibrary(intents: IntentMeta[]): Node[] {
  const byId = intentNodes(buildTree(intents))
  const groups = new Map<string, Node>()
  for (const intent of intents) {
    // The intent's group nodes, from `buildTree`, hold its steps with their IDs, so their results apply.
    for (const placed of byId.get(intent.id)!.children) {
      if (placed.kind !== 'group') continue
      const g = intent.steps[Number(placed.id.slice(placed.id.lastIndexOf(':') + 1))]!.group!
      if (!g.defined) continue
      let group = groups.get(g.defined)
      if (!group) {
        group = { id: `steps:${g.defined}`, kind: 'group', label: g.title, ...at(g.defined, intent.file), tags: [], children: [] }
        groups.set(g.defined, group)
      }
      group.children.push({ ...placed, id: `steps:${g.defined}:${placed.id}`, label: intent.title, ...(g.title !== group.label ? { description: g.title } : {}), tags: intent.tags })
    }
  }
  for (const g of groups.values()) g.description = `${g.file.split('/').at(-1)}:${g.loc?.line} · ${g.children.length} ${g.children.length === 1 ? 'use' : 'uses'}`
  return [...groups.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.loc!.line - b.loc!.line))
}

export interface StepResult {
  index: number
  status: Status
  durationMs: number
  error?: ErrorInfo
}

export interface IntentResult {
  status: Status
  durationMs: number
  attempt: number
  error?: ErrorInfo
  context?: unknown
  metrics?: Record<string, number>
  artifacts: Artifact[]
  rerun?: string
  steps: StepResult[]
}

export const FAILED: ReadonlySet<Status> = new Set(['failed', 'timeout', 'crashed'])

/** The final result of each intent in the latest runs of a project, with its steps, from the event stream. */
export class Results {
  readonly intents = new Map<string, IntentResult>()
  /** The intent that failed most recently and has not passed since, for the inspector when nothing is selected. */
  lastFailure: string | undefined
  private attempts = new Map<string, StepResult[]>()

  /** Takes one event; true when a final result changed. */
  add(e: RunEvent): boolean {
    if (e.type === 'intent:start') this.attempts.set(e.id, [])
    else if (e.type === 'step:end') this.attempts.get(e.id)?.push({ index: e.index, status: e.status, durationMs: e.durationMs, ...(e.error ? { error: e.error } : {}) })
    else if (e.type === 'intent:end' && e.final) {
      const { status, durationMs, attempt, error, context, metrics, artifacts, rerun } = e
      this.intents.set(e.id, { status, durationMs, attempt, ...(error ? { error } : {}), ...(context !== undefined ? { context } : {}), ...(metrics ? { metrics } : {}), artifacts, ...(rerun ? { rerun } : {}), steps: this.attempts.get(e.id) ?? [] })
      this.attempts.delete(e.id)
      if (FAILED.has(status)) this.lastFailure = e.id
      else if (this.lastFailure === e.id) this.lastFailure = undefined
      return true
    }
    return false
  }

  /** A node's status: its own result for intents and steps, else a summary of its children (failed wins, then flaky). */
  status(node: Node): Status | undefined {
    if (node.kind === 'step' && node.intentId) {
      const index = Number(/::step:(\d+)$/.exec(node.id)?.[1])
      const intent = this.intents.get(node.intentId)
      // A skipped or todo intent runs no steps; they share its status.
      return intent?.steps.find((s) => s.index === index)?.status ?? (intent?.status === 'skipped' || intent?.status === 'todo' ? intent.status : undefined)
    }
    if (node.kind === 'intent' && node.intentId) return this.intents.get(node.intentId)?.status
    const all = node.children.map((c) => this.status(c))
    if (all.some((s) => s && FAILED.has(s))) return 'failed'
    if (!all.length || all.some((s) => s === undefined)) return undefined
    if (all.includes('flaky')) return 'flaky'
    return all.every((s) => s === 'skipped' || s === 'todo') ? 'skipped' : all.some((s) => s === 'blocked') ? 'blocked' : 'passed'
  }
}
