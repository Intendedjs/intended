// TeamCity service messages, which JetBrains IDEs and TeamCity CI read as a live test tree. Every node carries an
// explicit nodeId and parentNodeId, because intents from parallel workers interleave on one stream.
import { stripVTControlCharacters } from 'node:util'
import { FAILING, type ErrorInfo, type EventOf, type RunEvent } from './events.ts'

export interface TeamcityWriter {
  onEvent(event: RunEvent): void
}

const ESCAPES: Record<string, string> = { '|': '||', "'": "|'", '\n': '|n', '\r': '|r', '[': '|[', ']': '|]', '\u0085': '|x', '\u2028': '|l', '\u2029': '|p' }

/** Escapes an attribute value the way TeamCity expects. */
export const tcEscape = (s: string): string => s.replace(/[|'\n\r[\]\u0085\u2028\u2029]/g, (c) => ESCAPES[c]!)

type Attrs = Record<string, string | number | undefined>

const message = (name: string, attrs: Attrs = {}) =>
  `##teamcity[${name}${Object.entries(attrs)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => ` ${k}='${tcEscape(stripVTControlCharacters(String(v)))}'`)
    .join('')}]\n`

const IGNORED: Record<string, string> = { skipped: 'skipped', todo: 'todo', blocked: 'blocked by an earlier step' }

const hint = (loc: string) => `intended://${loc}`

/** `testFailed` attributes for an error; `comparisonFailure` when it has both sides, so the IDE offers a diff. */
const failure = (error: ErrorInfo | undefined, fallback: string): Attrs => ({
  message: error?.message ?? fallback,
  details: error?.stack,
  ...(error?.expected !== undefined && error.actual !== undefined ? { type: 'comparisonFailure', expected: error.expected, actual: error.actual } : {}),
})

export function teamcity(write: (text: string) => void): TeamcityWriter {
  let started = false
  const files = new Set<string>()
  const features = new Map<string, { name: string; depth: number }>() // by nodeId; depth closes innermost first
  const intents = new Map<string, { title: string; steps: EventOf<'step:end'>[] }>()
  let errors = 0

  const openFile = (file: string) => {
    if (files.has(file)) return
    files.add(file)
    write(message('testSuiteStarted', { name: file, nodeId: file, parentNodeId: '0', locationHint: hint(`${file}:1:1`) }))
  }

  /** Opens the file and each enclosing feature; returns the node an intent goes under. */
  const openParents = (file: string, names: string[], loc: string | undefined): string => {
    openFile(file)
    let parent = file
    names.forEach((name, depth) => {
      const nodeId = `${file}::${names.slice(0, depth + 1).join(' > ')} > `
      if (!features.has(nodeId)) {
        features.set(nodeId, { name, depth })
        write(message('testSuiteStarted', { name, nodeId, parentNodeId: parent, locationHint: loc && hint(loc) }))
      }
      parent = nodeId
    })
    return parent
  }

  const leaf = (name: string, nodeId: string, parentNodeId: string, extra: Attrs, end: () => void) => {
    write(message('testStarted', { name, nodeId, parentNodeId, ...extra }))
    end()
  }

  const finishIntent = (e: EventOf<'intent:end'>) => {
    const intent = intents.get(e.id)
    if (!intent) return
    intents.delete(e.id)
    for (const s of intent.steps) {
      const name = `${s.keyword} ${s.title}`
      const nodeId = `${e.id}::step:${s.index}`
      leaf(name, nodeId, e.id, { locationHint: hint(s.loc ?? e.loc), metainfo: e.id }, () => {
        if (FAILING.has(s.status)) write(message('testFailed', { name, nodeId, ...failure(s.error, s.status) }))
        else if (IGNORED[s.status]) write(message('testIgnored', { name, nodeId, message: IGNORED[s.status] }))
        write(message('testFinished', { name, nodeId, duration: s.durationMs }))
      })
    }
    const own = `${e.id}::(intent)`
    const stepOwnsFailure = intent.steps.some((s) => FAILING.has(s.status) && (!e.error || s.error?.message === e.error.message))
    if (FAILING.has(e.status) && !stepOwnsFailure) {
      // Hooks, timeouts and crashes fail the intent without a failing step of their own.
      leaf('(intent)', own, e.id, { locationHint: hint(e.loc), metainfo: e.id }, () => {
        write(message('testFailed', { name: '(intent)', nodeId: own, ...failure(e.error, e.status) }))
        write(message('testFinished', { name: '(intent)', nodeId: own, duration: e.durationMs }))
      })
    } else if (!intent.steps.length && IGNORED[e.status]) {
      leaf('(intent)', own, e.id, { locationHint: hint(e.loc), metainfo: e.id }, () => {
        write(message('testIgnored', { name: '(intent)', nodeId: own, message: IGNORED[e.status] }))
        write(message('testFinished', { name: '(intent)', nodeId: own }))
      })
    }
    if (e.status === 'flaky') write(message('testStdOut', { name: intent.title, nodeId: e.id, out: `flaky: passed on attempt ${e.attempt}\n` }))
    write(message('testSuiteFinished', { name: intent.title, nodeId: e.id }))
  }

  return {
    onEvent(e) {
      if (!started) {
        started = true
        write(message('testingStarted'))
      }
      switch (e.type) {
        case 'run:start':
          write(message('testCount', { count: e.total }))
          if (e.intendedVersion) write(message('intendedVersion', { version: e.intendedVersion }))
          return
        case 'intent:start': {
          const open = intents.get(e.id)
          // A retry, or the crash path re-announcing an intent, keeps the open node and starts its steps over.
          if (open) return void (open.steps = [])
          const parentNodeId = openParents(e.file, e.features ?? [], e.loc)
          intents.set(e.id, { title: e.title, steps: [] })
          write(message('testSuiteStarted', { name: e.title, nodeId: e.id, parentNodeId, locationHint: e.loc && hint(e.loc), metainfo: e.id }))
          return
        }
        case 'step:end':
          intents.get(e.id)?.steps.push(e)
          return
        case 'intent:end':
          if (e.final) finishIntent(e)
          else if (intents.has(e.id)) intents.get(e.id)!.steps = []
          return
        case 'log': {
          const intent = e.id ? intents.get(e.id) : undefined
          if (intent) write(message(e.stream === 'stderr' ? 'testStdErr' : 'testStdOut', { name: intent.title, nodeId: e.id, out: e.text }))
          else write(e.text.endsWith('\n') ? e.text : `${e.text}\n`)
          return
        }
        case 'run:error': {
          const parentNodeId = e.file ?? '0'
          if (e.file) openFile(e.file)
          const nodeId = `${e.file ? `${e.file}::` : ''}(error)${e.file ? '' : ` ${++errors}`}`
          leaf('(error)', nodeId, parentNodeId, e.file ? { locationHint: hint(`${e.file}:1:1`) } : {}, () => {
            write(message('testFailed', { name: '(error)', nodeId, message: e.message, details: e.stack }))
            write(message('testFinished', { name: '(error)', nodeId }))
          })
          return
        }
        case 'run:end':
          // An intent whose worker died without a final result still closes, so the tree never hangs open.
          for (const [nodeId, { title }] of intents) write(message('testSuiteFinished', { name: title, nodeId }))
          intents.clear()
          for (const [nodeId, { name }] of [...features].sort(([, a], [, b]) => b.depth - a.depth)) write(message('testSuiteFinished', { name, nodeId }))
          for (const file of files) write(message('testSuiteFinished', { name: file, nodeId: file }))
          write(message('testingFinished'))
          return
      }
    },
  }
}
