import ts from 'typescript'
import { convertMocks } from './mocks.ts'
import { convertSnapshots } from './snapshots.ts'
import { convertAssert } from './assert.ts'
import { loopEach, MARK } from './each-loop.ts'
import { subtestSuites } from './subtests.ts'
import { hoistModuleMocks } from './module-mocks.ts'
import { templateTable } from './template-table.ts'

/** `info` notes report a change that needs no action; the rest are TODOs. */
export type Note = { line: number; message: string; info?: true }
/** While converting, a note also carries text that survives into the converted file, to find its line there. */
export type Anchored = Note & { anchor?: string }
/** The first line of a node's text, which conversion keeps (reindented, or inside a TODO comment). */
export const anchorOf = (node: ts.Node, sf: ts.SourceFile) => node.getText(sf).split('\n')[0]!.trim()
export type Result = { code: string; notes: Note[]; changed: boolean }

const FRAMEWORKS = new Set(['vitest', '@jest/globals', 'mocha', 'node:test', 'bun:test'])
const SUITE = new Set(['describe', 'context', 'suite', 'xdescribe', 'xcontext'])
const TEST = new Set(['it', 'test', 'specify', 'xit', 'xtest', 'xspecify'])
type HookKind = 'before' | 'after' | 'beforeEach' | 'afterEach'
// BDD (Mocha, Jest, Vitest) and Mocha's TDD interface.
const HOOKS: Record<string, HookKind> = {
  before: 'before', beforeAll: 'before', suiteSetup: 'before',
  after: 'after', afterAll: 'after', suiteTeardown: 'after',
  beforeEach: 'beforeEach', setup: 'beforeEach',
  afterEach: 'afterEach', teardown: 'afterEach',
}

type Mode = 'skip' | 'only' | undefined
type Suite = { labels: string[]; mode: Mode; timeout?: string; retries?: string; env?: string; each?: string; ctx?: string; beforeEach: string[]; afterEach: string[]; decls: string[] }
type Edit = { start: number; end: number; text: string }
type Fn = ts.ArrowFunction | ts.FunctionExpression

/** Keeps unconvertible code visible but inert, so the converted file still loads. */
const commented = (why: string, code: string) => `/* TODO(intended): ${why}\n${code.replaceAll('*/', '* /')}\n*/`
const isFn = (n: ts.Node | undefined): n is Fn => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n))

/**
 * Converts one Mocha / Jest / Vitest / node:test file to Intended.
 * describe → feature, it/test → intent. Hooks become environments (before/after) and a
 * given step with cleanups (beforeEach/afterEach). Mocha's `this.timeout` becomes an option and
 * `done` callbacks become promises. What cannot be converted safely is reported as a note.
 */
/** Converts one test file. `describe.each` and non-table `test.each` become loops first, one at a time. */
export function transform(source: string, fileName = 'file.ts'): Result {
  // File-level module mocks first: they move imports, so notes count lines of the hoisted source.
  const hoisted = hoistModuleMocks(source, fileName)
  // node:test tests that only run subtests become suites, one nesting level per pass.
  let suited = hoisted ?? source
  for (let next = subtestSuites(suited, fileName); next !== undefined; next = subtestSuites(suited, fileName)) suited = next
  const { code, notes, changed, source: looped } = loopAll(suited, fileName, undefined, hoisted !== undefined)
  // A docblock environment applies to one file; Intended sets environments for a run or a tag's project.
  const docblock = /@(jest|vitest)-environment\s+(\S+)/.exec(source)
  if (changed && docblock) {
    const line = source.slice(0, docblock.index).split('\n').length
    notes.push({ line, anchor: docblock[0], message: `this file asks for the ${docblock[2]} test environment; set environment in intended.config.ts, or tag its intents and set environment under projects` })
  }
  return { code, notes: relocate(notes, looped, code), changed }
}

/** Reparse each loop rewrite; relocate the final pass's notes into the converted output. */
function loopAll(source: string, fileName: string, format: string | undefined, mockImport: boolean, loopNotes: Anchored[] = []): Result & { notes: Anchored[]; source: string } {
  const result = transformOnce(source, fileName, format, mockImport)
  const looped = loopEach(source, fileName, result.notes, format)
  // Loops rewrite lines in place, so a loop's note keeps its line through the later passes.
  if (looped === undefined) return { ...result, notes: [...result.notes, ...loopNotes].sort((a, b) => a.line - b.line), source }
  return loopAll(looped.code, fileName, looped.format, mockImport, looped.note ? [...loopNotes, looped.note] : loopNotes)
}

/**
 * Notes count source lines, but the CLI prints them against the converted file, where setup moves into steps and
 * imports gain lines. Converted code keeps each line's text (reindented, or inside a TODO comment), so each note moves
 * to the next converted line holding its source line's text, searching in order. A note whose line is not found
 * keeps its source line.
 */
function relocate(notes: Anchored[], source: string, code: string): Note[] {
  const from = source.split('\n')
  const to = code.split('\n').map((l) => l.trim())
  let last = { source: 0, line: -1 }
  return notes.map(({ anchor, ...n }) => {
    const text = anchor || from[n.line - 1]?.trim()
    if (!text) return n
    // Notes on one source line share a converted line; a later line is searched for after the previous match.
    const start = n.line === last.source ? last.line : last.line + 1
    const find = (match: (l: string) => boolean) => {
      const i = to.findIndex((l, i) => i >= start && match(l))
      return i >= 0 ? i : to.findIndex(match)
    }
    const exact = find((l) => l === text)
    const i = exact >= 0 ? exact : find((l) => l.includes(text))
    if (i < 0) return n
    last = { source: n.line, line: i }
    return { ...n, line: i + 1 }
  })
}

/** `format` names the `eachTitle` from intended/compat that looped titles call, imported on the same line as Intended. */
function transformOnce(source: string, fileName: string, format: string | undefined, moduleMocks = false): Result & { notes: Anchored[] } {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const typed = /\.[cm]?tsx?$/.test(fileName)
  const mocks = convertMocks(sf)
  const snapshots = convertSnapshots(sf)
  const chai = convertAssert(sf)
  // Expression-level rewrites inside test bodies; each body carries the ones within it.
  const leafEdits = [...mocks.edits, ...snapshots.edits, ...chai.edits]
  const edits: Edit[] = []
  const notes: Anchored[] = [...mocks.notes, ...snapshots.notes, ...chai.notes]
  const used = new Set<string>()
  const envNames = new Set<string>()
  const counters: Record<string, number> = {}
  const nextName = (base: string) => `${base}${(counters[base] = (counters[base] ?? 0) + 1)}`
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  const note = (node: ts.Node, message: string) => notes.push({ line: lineOf(node), message, anchor: anchorOf(node, sf) })
  const indentOf = (node: ts.Node) => /^[ \t]*/.exec(source.slice(source.lastIndexOf('\n', node.getStart(sf) - 1) + 1))![0]
  let tests = 0
  let ownExpect = false

  // Framework imports and requires are removed; one Intended import (or require) replaces them.
  let insertAt = 0
  let esm = false
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt) || ts.isExportAssignment(stmt)) esm = true
    const spec = moduleOf(stmt)
    if (spec === undefined) continue
    insertAt = stmt.getEnd()
    if (FRAMEWORKS.has(spec)) {
      const bindings = ts.isImportDeclaration(stmt) ? stmt.importClause?.namedBindings : undefined
      if (bindings && ts.isNamedImports(bindings) && bindings.elements.some((e) => e.name.text === 'expect')) used.add('expect')
      edits.push({ start: stmt.getFullStart(), end: stmt.getEnd(), text: '' })
    } else if (declaresExpect(stmt)) ownExpect = true
  }
  const cjs = !esm && /\brequire\(/.test(source)
  const nodeTest = sf.statements.some((s) => moduleOf(s) === 'node:test')

  /** A function declared at the top of this file, by the name a call uses. */
  const helperOf = (callee: ts.Expression): ts.FunctionDeclaration | Fn | undefined => {
    if (!ts.isIdentifier(callee)) return undefined
    for (const s of sf.statements) {
      if (ts.isFunctionDeclaration(s) && s.name?.text === callee.text && s.body) return s
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.name.text === callee.text && isFn(d.initializer)) return d.initializer
    }
    return undefined
  }
  // Helpers in this file that receive a node:test context are rewritten once, wherever they are called from.
  const nodeHelpers = new Set<ts.ParameterDeclaration>()

  /**
   * node:test context members inside one test or hook, rewritten to Intended's tools or reported. A context passed
   * to a helper declared in this file rewrites that helper's parameter too, into `edits`.
   */
  const nodeContextEdits = (fn: ts.FunctionLikeDeclaration, name: string) => {
    const local: Edit[] = []
    let afters = 0
    const renamed: Record<string, string> = { after: 'cleanup', name: 'title' }
    const hints: Record<string, string> = {
      test: 'nested t.test() subtests have no Intended equivalent: make each one its own intent',
      skip: "t.skip() keeps running in node:test but stops the intent in Intended: use t.skip() where the test should end, or intent.skip",
      todo: 'use intent.todo for the whole intent',
      plan: 'Intended has no assertion plan: count calls and assert the total',
      diagnostic: 'Intended has no diagnostics: log, or attach a file with t.attach',
      before: 'move it to a hook or the start of the intent',
      beforeEach: 'move it to a beforeEach hook',
      afterEach: 'move it to an afterEach hook',
    }
    const walk = (node: ts.Node) => {
      // A nested function that declares the same name has its own binding.
      if (node !== fn && ts.isFunctionLike(node) && node.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === name)) return
      if (ts.isIdentifier(node) && node.text === name && !(ts.isParameter(node.parent) && node.parent.name === node)) {
        const parent = node.parent
        if (ts.isPropertyAccessExpression(parent) && parent.name === node) return
        if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          const member = parent.name.text
          // Anchored on the rewritten text, which is what the converted file contains.
          if (member === 'after' && afters++) notes.push({ line: lineOf(parent), message: `node:test runs ${name}.after hooks in registration order; ${name}.cleanup runs them in reverse: check the order still works`, anchor: anchorOf(parent.parent, sf).replace(`${name}.after`, `${name}.cleanup`) })
          if (renamed[member]) local.push({ start: parent.name.getStart(sf), end: parent.name.getEnd(), text: renamed[member]! })
          else if (member !== 'mock' && member !== 'signal') note(parent, hints[member] ?? `${name}.${member} is node:test's test context API, which Intended's tools do not have`)
          return
        }
        const helper = ts.isCallExpression(parent) && !parent.arguments.some(ts.isSpreadElement) ? helperOf(parent.expression) : undefined
        const param = helper?.parameters[(parent as ts.CallExpression).arguments.indexOf(node)]
        if (param && !param.dotDotDotToken && ts.isIdentifier(param.name) && helper!.body) {
          if (!nodeHelpers.has(param)) {
            nodeHelpers.add(param)
            edits.push(...nodeContextEdits(helper!, param.name.text))
          }
        } else note(ts.isCallExpression(parent) ? parent : node, `${name} is node:test's test context, but Intended passes its tools here: code that receives it must use ${name}.cleanup for after and ${name}.title for name`)
      }
      ts.forEachChild(node, walk)
    }
    if (fn.body) walk(fn.body)
    return local
  }

  /** Mocha `this.x()` calls inside a test or hook body: options, removals, notes. */
  const thisCalls = (fn: Fn, where: 'test' | 'beforeEach' | 'afterEach' | 'worker') => {
    const local: Edit[] = []
    let timeout: string | undefined
    let shared = false
    const walk = (node: ts.Node): void => {
      // A nested `function` has its own `this`; arrows share it.
      if (node !== fn && (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isClassLike(node) || ts.isMethodDeclaration(node))) return
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        const access = node.parent
        const call = access.parent
        const method = ts.isPropertyAccessExpression(access) && access.expression === node ? access.name.text : undefined
        const stmt = call && ts.isCallExpression(call) && call.expression === access && ts.isExpressionStatement(call.parent) ? call.parent : undefined
        const arg = stmt && (call as ts.CallExpression).arguments[0]
        if (stmt && method === 'timeout' && arg && ts.isNumericLiteral(arg)) {
          timeout = arg.text
          local.push({ start: stmt.getFullStart(), end: stmt.getEnd(), text: '' })
          if (where !== 'test') note(stmt, 'this.timeout() in a hook was removed: hooks share the intent timeout (or set `timeout` in the config)')
        } else if (stmt && method === 'slow') {
          local.push({ start: stmt.getFullStart(), end: stmt.getEnd(), text: '' })
        } else if (method === 'skip' || method === 'retries') {
          const supported = ts.isFunctionExpression(fn) && ts.isCallExpression(call) && call.expression === access
            && (method === 'skip' ? (where === 'test' || where === 'beforeEach') && call.arguments.length === 0
              : where === 'test' && (call.arguments.length === 0 || call.arguments.length === 1 && !!stmt))
          if (supported) {
            const tools = mocks.tools.get(fn) ?? mocks.toolName
            mocks.tools.set(fn, tools)
            local.push({ start: access.getStart(sf), end: access.getEnd(), text: `${tools}.${method}` })
          } else {
            const reason = `this.${method}() needs manual migration in this scope or expression; use per-intent tools/options`
            note(node, reason)
            let target: ts.Node = ts.isCallExpression(call) && call.expression === access ? call : access
            while ((ts.isPropertyAccessExpression(target.parent) || ts.isElementAccessExpression(target.parent) || ts.isCallExpression(target.parent)) && target.parent.expression === target) target = target.parent
            local.push({ start: target.getStart(sf), end: target.getEnd(), text: `void (${commented(reason, target.getText(sf))} undefined)` })
          }
        } else if (method === 'currentTest' || method === 'test') {
          note(node, `this.${method} is Mocha's runtime object, which Intended does not have: use the intent title or t.cleanup(({ status }) => ...)`)
        } else if (ts.isFunctionExpression(fn)) {
          // Shared values (`this.user = ...`) live on a per-suite object, as in Mocha.
          shared = true
        } else {
          note(node, "an arrow function uses `this`, which is the suite's, not Mocha's test context: pass the value through a variable")
        }
        return
      }
      ts.forEachChild(node, walk)
    }
    walk(fn)
    return { timeout, local, shared }
  }

  /** Function text with local edits applied, bound to its suite's `this` object; `done` callbacks become a promise. */
  const fnText = (fn: Fn, local: Edit[], ctx?: string, rowParams = false, hook = false) => {
    const start = fn.getStart(sf)
    local = [...local, ...leafEdits.filter((e) => e.start >= start && e.end <= fn.getEnd())]
    const tools = mocks.tools.get(fn)
    const isThis = (p: ts.ParameterDeclaration) => ts.isIdentifier(p.name) && p.name.text === 'this'
    const params = fn.parameters.filter((p) => !isThis(p))
    // node:test passes its test context first and `done` second. Intended passes (context, tools), and the tools
    // cover the context's common members, so the parameter moves to the tools position.
    const nodeContext = nodeTest && !rowParams ? params[0] : undefined
    let nodeName: string | undefined
    if (nodeContext && tools) note(nodeContext, "the test mixes Jest/Vitest mocks with node:test's test context: use the context's t.mock instead")
    else if (nodeContext && !ts.isIdentifier(nodeContext.name)) note(nodeContext, "node:test's test context is destructured: Intended passes its tools in that position (cleanup for after, title for name)")
    else if (nodeContext) {
      nodeName = (nodeContext.name as ts.Identifier).text
      local = [...local, ...nodeContextEdits(fn, nodeName)]
      if (!params[1]) {
        const parens = fn.getChildren(sf).some((c) => c.kind === ts.SyntaxKind.OpenParenToken && c.end <= nodeContext.getStart(sf))
        const annotated = hook && typed ? `${mocks.contextName}: unknown, ${nodeName}: import('intended').Tools` : `${mocks.contextName}, ${nodeName}`
        local.push({ start: nodeContext.getStart(sf), end: nodeContext.getEnd(), text: parens ? annotated : `(${annotated})` })
      }
    }
    if (tools && !nodeContext) {
      const annotation = (hook || ctx) && typed ? ": import('intended').Tools" : ''
      const at = fn.parameters.end
      const parens = fn.getChildren(sf).some((c) => c.kind === ts.SyntaxKind.OpenParenToken && c.end <= (params[0]?.getStart(sf) ?? fn.body.getStart(sf)))
      if (!parens && params.length && !local.some((e) => e.start === params[0]!.getStart(sf) && e.end === params.at(-1)!.getEnd())) {
        local.push({ start: params[0]!.getStart(sf), end: at, text: `(${params.map((p) => p.getText(sf)).join(', ')}, ${tools}${annotation})` })
      } else {
        // Table parameter rewrites already supply their own parentheses for a bare arrow.
        const table = local.find((e) => e.start === params[0]?.getStart(sf) && e.end === params.at(-1)?.getEnd())
        if (!parens && table) table.text = `${table.text.slice(0, -1)}, ${tools}${annotation})`
        else local.push({ start: at, end: at, text: `${fn.parameters.length ? ', ' : ''}${params.length ? '' : `${mocks.contextName}${annotation ? ': unknown' : ''}, `}${tools}${annotation}` })
      }
    }
    if (ctx && typed && !fn.parameters.some(isThis))
      local = [...local, { start: fn.parameters.pos, end: fn.parameters.pos, text: `this: any${fn.parameters.length || tools ? ', ' : ''}` }]
    let text = fn.getText(sf)
    for (const e of [...local].sort((a, b) => b.start - a.start)) text = text.slice(0, e.start - start) + e.text + text.slice(e.end - start)
    // Table tests take the row, not a `done` callback.
    const done = nodeTest ? !rowParams && params.length > 1 && !!nodeName : !rowParams && fn.parameters.some((p) => !isThis(p))
    if (!done) return ctx ? `${text}.bind(${ctx})` : text
    const err = typed ? 'err?: unknown' : 'err'
    const call = ctx ? `(${text}).call(${ctx}, ` : `(${text})(`
    if (nodeName) {
      const params = hook && typed ? `${mocks.contextName}: unknown, ${mocks.toolName}: import('intended').Tools` : `${mocks.contextName}, ${mocks.toolName}`
      return `(${params}) => new Promise${typed ? '<void>' : ''}((resolve, reject) => ${call}${mocks.toolName}, (${err}) => (err ? reject(err) : resolve())))`
    }
    const toolParams = tools ? hook && typed ? `${mocks.contextName}: unknown, ${tools}: import('intended').Tools` : `${mocks.contextName}, ${tools}` : ''
    return `(${toolParams}) => new Promise${typed ? '<void>' : ''}((resolve, reject) => ${call}(${err}) => (err ? reject(err) : resolve())${tools ? `, ${tools}` : ''}))`
  }

  /** Mocha's per-suite `this`: nested suites inherit from their parent's object. Created on first use. */
  const ctxFor = (stack: Suite[]) => {
    // The file root only gets one when a top-level test or hook uses `this`.
    const chain = stack.length > 1 ? stack.slice(1) : stack
    chain.forEach((s, i) => {
      if (s.ctx) return
      s.ctx = nextName('mochaThis')
      s.decls.unshift(`const ${s.ctx} = ${i ? `Object.create(${chain[i - 1]!.ctx})` : '{}'}`)
    })
    return chain.at(-1)!.ctx!
  }

  const visitSuiteBody = (stmts: readonly ts.Statement[], chain: Suite[], bodyStart: number | undefined) => {
    const suite = chain.at(-1)!
    // Hooks apply to the whole suite, wherever they appear in it, so collect them first.
    const before: string[] = []
    const after: string[] = []
    for (const stmt of stmts) {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue
      const callee = stmt.expression.expression
      const kind = ts.isIdentifier(callee) ? HOOKS[callee.text] : undefined
      const fn = stmt.expression.arguments.at(-1)
      if (!kind || !isFn(fn)) continue
      const name = nextName(kind)
      const { local, shared } = thisCalls(fn, kind === 'beforeEach' || kind === 'afterEach' ? kind : 'worker')
      edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: `const ${name} = ${fnText(fn, local, shared ? ctxFor(chain) : undefined, false, true)}` })
      // A node:test per-test hook takes the test context, which Intended's hook steps pass as tools.
      const context = nodeTest ? fn.parameters.find((p) => !(ts.isIdentifier(p.name) && p.name.text === 'this')) : undefined
      if (mocks.tools.has(fn) || (context && (kind === 'beforeEach' || kind === 'afterEach'))) toolHooks.add(name)
      else if (context && ts.isIdentifier(context.name) && new RegExp(`\\b${context.name.text}\\b`).test(fn.body.getText(sf)))
        note(stmt, `node:test passes ${kind} hooks a suite context; Intended runs them once per worker without one: use module scope instead of ${context.name.text}`)
      ;({ before, after, beforeEach: suite.beforeEach, afterEach: suite.afterEach })[kind].push(name)
    }
    if (before.length || after.length) {
      used.add('defineEnvironment')
      suite.env = nextName('suiteHooks')
      // Environment names are unique per run; Mocha allows two suites with the same title.
      const base = [fileName, ...suite.labels].join(' > ')
      let envName = base
      for (let n = 2; envNames.has(envName); n++) envName = `${base} (${n})`
      envNames.add(envName)
      const calls = (names: string[]) => `async () => { ${names.map((n) => `await ${n}()`).join('; ')} }`
      const teardown = after.length ? `, teardown: ${calls([...after])}` : ''
      suite.decls.push(`// before/after hooks: run once per worker; after hooks run when the worker shuts down.\nconst ${suite.env} = defineEnvironment(${JSON.stringify(envName)}, { scope: 'worker', setup: ${calls(before)}${teardown} })`)
    }
    for (const stmt of stmts) visit(stmt, chain)
    // Declarations go first in the suite: intents reference them as they are declared.
    if (bodyStart !== undefined && suite.decls.length) {
      const indent = stmts[0] ? indentOf(stmts[0]) : ''
      edits.push({ start: bodyStart, end: bodyStart, text: `\n${suite.decls.join('\n').split('\n').map((l) => indent + l).join('\n')}\n${indent}` })
    }
  }

  const root: Suite = { labels: [], mode: undefined, beforeEach: [], afterEach: [], decls: [] }
  const toolHooks = new Set<string>()
  const internalHooks = new Set<string>()
  if (mocks.reset) {
    const setup = nextName('mockResetCleanup')
    root.beforeEach.push(setup)
    toolHooks.add(setup)
    internalHooks.add(setup)
    root.decls.push(`const ${mocks.reset.name} = ${mocks.reset.create}()`, `const ${setup} = (${typed ? `${mocks.contextName}: unknown, t: import('intended').Tools` : `${mocks.contextName}, t`}) => { ${mocks.reset.name}.begin(t) }`)
  }
  if (mocks.global) {
    const cleanup = nextName('mockCleanup')
    root.beforeEach.push(cleanup)
    toolHooks.add(cleanup)
    internalHooks.add(cleanup)
    root.decls.push(`const ${cleanup} = (${typed ? `${mocks.contextName}: unknown, t: import('intended').Tools` : `${mocks.contextName}, t`}) => { t.cleanup(() => { ${mocks.globalName}.restoreAll() }) }`)
  }

  /** One reusable step per suite that runs the beforeEach hooks of the whole chain, outer first. */
  const eachStep = (stack: Suite[]) => {
    // Declared in the innermost suite that has hooks of its own; nested suites without hooks reuse it.
    const chain = stack.slice(0, stack.findLastIndex((s) => s.beforeEach.length || s.afterEach.length) + 1)
    const suite = chain.at(-1)
    if (!suite) return undefined
    if (suite.each) return suite.each
    const levels = chain.filter((s) => s.beforeEach.length || s.afterEach.length)
    used.add('step')
    suite.each = nextName('eachHooks')
    const lone = levels.length === 1 && levels[0]!.beforeEach.length === 1 && !levels[0]!.afterEach.length
    const tools = levels.some((s) => [...s.beforeEach, ...s.afterEach].some((n) => toolHooks.has(n)))
    const invoke = (n: string) => `${n}(${toolHooks.has(n) ? 'undefined, t' : ''})`
    if (lone) suite.decls.push(`const ${suite.each} = step('the beforeEach hooks', (${tools ? `${mocks.contextName}, t` : ''}) => ${invoke(levels[0]!.beforeEach[0]!)})`)
    else {
      const lines = levels.flatMap((s) => [
        // Internal cleanup must outlive afterEach; user setup may skip or fail before it finishes.
        ...s.beforeEach.filter(n => internalHooks.has(n)).map((n) => `  await ${invoke(n)}`),
        ...[...s.afterEach].reverse().map((n) => `  t.cleanup(() => ${invoke(n)})`),
        ...s.beforeEach.filter(n => !internalHooks.has(n)).map((n) => `  await ${invoke(n)}`),
      ])
      const cleanups = levels.some((s) => s.afterEach.length)
      suite.decls.push(`const ${suite.each} = step('the beforeEach hooks', async (${cleanups || tools ? `${mocks.contextName}, t` : ''}) => {\n${lines.join('\n')}\n})`)
    }
    return suite.each
  }

  const visit = (node: ts.Node, stack: Suite[]): void => {
    if (ts.isCallExpression(node) && convertCall(node, stack)) return
    ts.forEachChild(node, (child) => visit(child, stack))
  }

  /** Splits `it.only` / `xit` / `describe.skip` into a base name and a mode. */
  const parseCallee = (callee: ts.Expression) => {
    let base: string | undefined
    let modifier: string | undefined
    if (ts.isIdentifier(callee)) base = callee.text
    else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) [base, modifier] = [callee.expression.text, callee.name.text]
    if (base?.startsWith('x') && (SUITE.has(base) || TEST.has(base))) [base, modifier] = [base.slice(1), modifier ?? 'skip']
    return { base, modifier }
  }

  /** The array literal behind a rows expression: inline, `as const`, or a `const` in this file. */
  const rowsLiteral = (expr: ts.Expression): ts.ArrayLiteralExpression | undefined => {
    while (ts.isAsExpression(expr) || ts.isParenthesizedExpression(expr) || ts.isSatisfiesExpression(expr)) expr = expr.expression
    if (ts.isArrayLiteralExpression(expr)) return expr
    if (!ts.isIdentifier(expr)) return undefined
    let found: ts.Expression | undefined
    const walk = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === expr.text && n.initializer && ts.getCombinedNodeFlags(n) & ts.NodeFlags.Const) found = n.initializer
      ts.forEachChild(n, walk)
    }
    walk(sf)
    return found && found !== expr ? rowsLiteral(found) : undefined
  }

  const isPrimitive = (e: ts.Expression): boolean =>
    ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || ts.isBigIntLiteral(e) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(e.kind) ||
    (ts.isPrefixUnaryExpression(e) && ts.isNumericLiteral(e.operand)) || (ts.isIdentifier(e) && (e.text === 'undefined' || e.text === 'NaN' || e.text === 'Infinity'))

  /** Keys every object row has, or undefined when a row is not a plain object literal with known keys. */
  const commonKeys = (rows: readonly ts.Expression[]): Set<string> | undefined => {
    let keys: Set<string> | undefined
    for (const row of rows) {
      if (!ts.isObjectLiteralExpression(row)) return undefined
      const own = new Set<string>()
      for (const prop of row.properties) {
        if (!(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) return undefined
        own.add(prop.name.text)
      }
      keys = keys ? new Set([...keys].filter((k) => own.has(k))) : own
    }
    return keys
  }

  /** Jest/Vitest title formats to Intended's: `%s`/`%i`/... read the row's values, `%#` and `$#` its index; other `$` are escaped. */
  const eachTitle = (title: string, shape: 'object' | 'array' | 'primitive', keys: Set<string>) => {
    let arg = 0
    return title.replace(/%%|%#|\$#|%[sdifjoOpc]|\$([A-Za-z_]\w*(?:\.\w+)*)|\$/g, (m, path: string | undefined, offset: number, rest: string) => {
      if (m === '%%') return '%'
      if (m === '%#' || m === '$#') return '$index'
      if (m.startsWith('%')) return shape === 'array' ? `$value.${arg++}` : shape === 'primitive' && !arg++ ? '$value' : m
      if (path && shape === 'object' && keys.has(path.split('.')[0]!)) return m
      // A `$` before a digit or a space stays literal in Intended; before a name it needs escaping.
      return m === '$' && !/^[A-Za-z_$]/.test(rest.slice(offset + 1)) ? m : `$$${m.slice(1)}`
    })
  }

  /** Converts one `it.each` table, or returns why it cannot. */
  const modeOf = (parent: Suite, modifier: string | undefined) => (parent.mode === 'skip' || modifier === 'skip' ? 'skip' : modifier === 'only' || parent.mode === 'only' ? 'only' : modifier)

  /** Writes the converted intent: one line when it needs no setup, otherwise `.given()` steps for its environments and per-test setup. */
  /** Intended ids come from titles, so an empty or repeated literal title (both allowed by Jest/Vitest) is made unique. */
  const titles = new Set<string>()
  // One counter per loop nest whose titles cannot vary, declared at the top of the file.
  const loopCounters = new Map<ts.Node, string>()
  /** The outermost loop around `node`, not counting loops made from tables (their titles carry the row). */
  const outerLoop = (node: ts.Node): ts.Node | undefined => {
    let outer: ts.Node | undefined
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isForOfStatement(p) || ts.isForInStatement(p) || ts.isForStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) {
        if (!p.getFullText(sf).trimStart().startsWith(MARK)) outer = p
      } else if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && p.expression.name.text === 'forEach') outer = p
    }
    return outer
  }
  /** Whether `title` reads a name declared inside `loop` (its variable, callback parameters, or a const in its body). */
  const variesIn = (title: ts.Expression, loop: ts.Node) => {
    const declared = new Set<string>()
    const collect = (n: ts.Node): void => {
      if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) declared.add(n.name.text)
      ts.forEachChild(n, collect)
    }
    collect(loop)
    let varies = false
    const read = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && declared.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) varies = true
      ts.forEachChild(n, read)
    }
    read(title)
    return varies
  }
  const uniqueTitle = (title: ts.Expression | undefined, stack: Suite[]) => {
    const loop = title && outerLoop(title)
    if (title && loop) {
      // A title made from the loop's values stays as written: if two iterations repeat one, Intended's duplicate-title
      // error says to put the index in it. A title no iteration can change repeats for certain, so it is numbered.
      if (variesIn(title, loop)) return title.getText(sf)
      let counter = loopCounters.get(loop)
      if (!counter) {
        counter = 'loopTitle'
        for (let i = loopCounters.size + 1; new RegExp(`\\b${counter}\\b`).test(source) || [...loopCounters.values()].includes(counter); i++) counter = `loopTitle${i}`
        loopCounters.set(loop, counter)
      }
      notes.push({ line: lineOf(title), message: `test title ${title.getText(sf)} is the same in every iteration of its loop; numbered (1), (2)... because Intended ids come from titles`, info: true, anchor: `++${counter}` })
      return `(${title.getText(sf)}) + ' (' + ++${counter} + ')'`
    }
    if (!title || !ts.isStringLiteralLike(title)) return title?.getText(sf) ?? "''"
    const path = stack.flatMap((s) => s.labels).join(' > ')
    let text = title.text || 'untitled'
    for (let i = 2; titles.has(`${path}::${text}`); i++) text = `${title.text || 'untitled'} (${i})`
    titles.add(`${path}::${text}`)
    if (text === title.text) return title.getText(sf)
    notes.push({ line: lineOf(title), message: `test title ${JSON.stringify(title.text)} ${title.text ? 'repeats an earlier one' : 'is empty'}; renamed to ${JSON.stringify(text)} because Intended ids come from titles`, info: true, anchor: text })
    return `'${text.replace(/[\\']/g, (c) => `\\${c}`)}'`
  }
  const emitIntent = (call: ts.CallExpression, target: ts.Node, head: string, titleText: string, opts: string, fn: Fn, body: string, stack: Suite[]) => {
    const tail = target === call ? '' : source.slice(call.getEnd(), target.getEnd())
    const envs = stack.filter((s) => s.env).map((s) => s.env!)
    const each = eachStep(stack)
    if (!envs.length && !each) {
      edits.push({ start: call.getStart(sf), end: call.getEnd() + tail.length, text: `${head}(${titleText}${opts}, ${body})${tail}` })
      return
    }
    const pad = `${indentOf(target)}  `
    const steps = [...envs, ...(each ? [each] : [])].map((name, i) => `.${i ? 'and' : 'given'}(${name})`)
    steps.push(`.then(${titleText}, ${reindent(fn, body)})`)
    edits.push({ start: call.getStart(sf), end: call.getEnd() + tail.length, text: `${head}(${titleText}${opts})\n${steps.map((st) => pad + st).join('\n')}${tail}` })
  }

  const convertEach = (call: ts.CallExpression, inner: ts.CallExpression | ts.TaggedTemplateExpression, modifier: string | undefined, stack: Suite[]): string | undefined => {
    if (modifier && !['only', 'skip', 'concurrent'].includes(modifier)) return `${modifier} tables are not supported`
    const [title, fn, third] = call.arguments
    if (!title || !ts.isStringLiteralLike(title)) return 'the title is not a string literal'
    if (!isFn(fn)) return 'the test body is not a function'
    const target = ts.isExpressionStatement(call.parent) ? call.parent : call
    let rowsText: string
    let shape: 'object' | 'array' | 'primitive'
    let keys = new Set<string>()
    let arity = 1
    if (ts.isTaggedTemplateExpression(inner)) {
      const table = templateTable(inner.template, sf, indentOf(target))
      if (!table) return 'the template table could not be read'
      ;[rowsText, shape, keys] = [table.text, 'object', table.keys]
    } else {
      const rows = inner.arguments[0] && rowsLiteral(inner.arguments[0])
      if (!rows || !rows.elements.length) return 'the rows are not an array literal in this file'
      rowsText = inner.arguments[0]!.getText(sf)
      const els = rows.elements
      const objectKeys = commonKeys(els)
      if (objectKeys) [shape, keys] = ['object', objectKeys]
      else if (els.every(ts.isArrayLiteralExpression)) [shape, arity] = ['array', Math.min(...(els as readonly ts.ArrayLiteralExpression[]).map((e) => e.elements.length))]
      else if (els.every(isPrimitive)) shape = 'primitive'
      else return 'the rows mix shapes or are not literals'
    }
    // Vitest formats a placeholder past the row's values as undefined; Intended's `$value` titles cannot.
    const placeholders = (title.text.replace(/%%/g, '').match(/%[sdifjoOpc]/g) ?? []).length
    if (placeholders > (shape === 'array' ? arity : shape === 'primitive' ? 1 : 0)) return 'the title has placeholders the rows do not fill'
    const params = fn.parameters
    if (params.some((p) => ts.isIdentifier(p.name) && p.name.text === 'this')) return 'the test uses `this`'
    if (params.length > arity) return 'the test takes a done callback: make it async'
    const { timeout, local, shared } = thisCalls(fn, 'test')
    if (shared) return 'the test uses `this`'
    // The row is the intent's context: plain-object rows as they are, others as `{ value }`.
    if (shape !== 'object' && params.length) {
      const names = params.map((p) => `${p.dotDotDotToken ? '...' : ''}${p.name.getText(sf)}${p.initializer ? ` = ${p.initializer.getText(sf)}` : ''}`)
      const pattern = `{ value: ${shape === 'array' ? `[${names.join(', ')}]` : names[0]} }`
      const parens = fn.getChildren(sf).some((c) => c.kind === ts.SyntaxKind.OpenParenToken && c.end <= params[0]!.getStart(sf))
      local.push({ start: params[0]!.getStart(sf), end: params.at(-1)!.getEnd(), text: parens ? pattern : `(${pattern})` })
    }
    tests++
    used.add('intent')
    const parent = stack.at(-1)!
    const mode = modeOf(parent, modifier)
    const quote = title.getText(sf)[0]!
    const text = eachTitle(title.text, shape, keys).replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`).replaceAll('\n', '\\n')
    const titleText = `${quote}${text}${quote}`
    const ms = timeout ?? (third && ts.isNumericLiteral(third) ? third.text : undefined) ?? parent.timeout
    const settings = [...(ms ? [`timeout: ${ms}`] : []), ...(parent.retries ? [`retries: ${parent.retries}`] : [])]
    const opts = settings.length ? `, { ${settings.join(', ')} }` : ''
    const body = fnText(fn, local, undefined, true)
    emitIntent(call, target, `intent${mode ? `.${mode}` : ''}.each(${rowsText})`, titleText, opts, fn, body, stack)
    return undefined
  }

  const convertCall = (call: ts.CallExpression, stack: Suite[]): boolean => {
    const callee = call.expression
    // `it.each(rows)(...)` and Vitest/Jest template tables `it.each`a | b`(...)`.
    const eachAccess = ts.isCallExpression(callee) ? callee.expression : ts.isTaggedTemplateExpression(callee) ? callee.tag : undefined
    if (eachAccess && ts.isPropertyAccessExpression(eachAccess) && eachAccess.name.text === 'each') {
      const owner = parseCallee(eachAccess.expression)
      if (!owner.base || !(TEST.has(owner.base) || SUITE.has(owner.base))) return false
      const name = eachAccess.expression.getText(sf)
      const reason = TEST.has(owner.base)
        ? convertEach(call, callee as ts.CallExpression | ts.TaggedTemplateExpression, owner.modifier, stack)
        : 'use a for loop over feature() and intent()'
      if (reason === undefined) return true
      note(call, `${name}.each was not converted: ${reason}`)
      const target = ts.isExpressionStatement(call.parent) ? call.parent : call
      edits.push({ start: target.getStart(sf), end: target.getEnd(), text: commented(`${name}.each is not converted: ${reason}.`, target.getText(sf)) })
      return true
    }
    const { base, modifier } = parseCallee(callee)
    if (!base) return false
    const parent = stack.at(-1)!

    if (SUITE.has(base)) {
      if (modifier && modifier !== 'only' && modifier !== 'skip') return false
      const [title, fn] = call.arguments
      if (!title || !isFn(fn)) return false
      used.add('feature')
      edits.push({ start: callee.getStart(sf), end: callee.getEnd(), text: 'feature' })
      const label = ts.isStringLiteralLike(title) ? title.text : title.getText(sf)
      const suite: Suite = { labels: [...parent.labels, label], mode: parent.mode === 'skip' ? 'skip' : ((modifier as Mode) ?? parent.mode), beforeEach: [], afterEach: [], decls: [] }
      suite.timeout = parent.timeout
      suite.retries = parent.retries
      if (!ts.isBlock(fn.body)) return visit(fn.body, [...stack, suite]), true
      const retryCalls: ts.CallExpression[] = []
      const findRetries = (node: ts.Node): void => {
        if (node !== fn.body && (ts.isFunctionLike(node) || ts.isClassLike(node))) return
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword && node.expression.name.text === 'retries') retryCalls.push(node)
        ts.forEachChild(node, findRetries)
      }
      findRetries(fn.body)
      if (retryCalls.length) {
        let budget = nextName('mochaRetries')
        while (new RegExp(`\\b${budget}\\b`).test(source)) budget = nextName('mochaRetries')
        suite.decls.push(`let ${budget}${typed ? ': number | undefined' : ''} = ${parent.retries ?? 'undefined'}`)
        suite.retries = budget
        for (const retry of retryCalls) {
          if (ts.isFunctionExpression(fn) && retry.arguments.length === 1 && ts.isExpressionStatement(retry.parent)) {
            edits.push({ start: retry.getStart(sf), end: retry.getEnd(), text: `${budget} = ${retry.arguments[0]!.getText(sf)}` })
          } else {
            const reason = 'suite this.retries() getters/chains or arrow callbacks need manual migration'
            note(retry, reason)
            let target: ts.Node = retry
            while ((ts.isPropertyAccessExpression(target.parent) || ts.isElementAccessExpression(target.parent) || ts.isCallExpression(target.parent)) && target.parent.expression === target) target = target.parent
            edits.push({ start: target.getStart(sf), end: target.getEnd(), text: `void (${commented(reason, target.getText(sf))} undefined)` })
          }
        }
      }
      // `this.timeout(n)` directly in a suite applies to every intent inside it.
      for (const stmt of fn.body.statements) {
        const call = ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression) ? stmt.expression : undefined
        const access = call?.expression
        if (!call || !access || !ts.isPropertyAccessExpression(access) || access.expression.kind !== ts.SyntaxKind.ThisKeyword) continue
        const arg = call.arguments[0]
        if (access.name.text === 'timeout' && arg && ts.isNumericLiteral(arg)) suite.timeout = arg.text
        else if (access.name.text !== 'slow') continue
        edits.push({ start: stmt.getFullStart(), end: stmt.getEnd(), text: '' })
      }
      visitSuiteBody(fn.body.statements, [...stack, suite], fn.body.getStart(sf) + 1)
      return true
    }

    if (!TEST.has(base)) return false
    if (modifier && !['only', 'skip', 'todo', 'concurrent'].includes(modifier)) return false
    tests++
    const [title, fn, third] = call.arguments
    const titleText = uniqueTitle(title, stack)
    const mode = modeOf(parent, modifier)
    const target = ts.isExpressionStatement(call.parent) ? call.parent : call

    if (!isFn(fn) || mode === 'todo') {
      used.add('intent')
      edits.push({ start: call.getStart(sf), end: call.getEnd(), text: `intent.todo(${titleText})` })
      return true
    }
    const { timeout, local, shared } = thisCalls(fn, 'test')
    const ms = timeout ?? (third && ts.isNumericLiteral(third) ? third.text : undefined) ?? parent.timeout
    const settings = [...(ms ? [`timeout: ${ms}`] : []), ...(parent.retries ? [`retries: ${parent.retries}`] : [])]
    const opts = settings.length ? `, { ${settings.join(', ')} }` : ''
    const body = fnText(fn, local, shared ? ctxFor(stack) : undefined)
    used.add('intent')
    emitIntent(call, target, `intent${mode ? `.${mode}` : ''}`, titleText, opts, fn, body, stack)
    return true
  }

  visitSuiteBody(sf.statements, [root], undefined)
  if (!tests) return { code: source, notes: [], changed: false }

  if (source.match(/\bexpect\s*\(/) && !ownExpect) used.add('expect')
  if (moduleMocks) used.add('mockImport')
  const names = [...used].sort()
  const titleImport = format === 'eachTitle' ? 'eachTitle' : `eachTitle${cjs ? ':' : ' as'} ${format}`
  const formatImport = !format ? '' : cjs ? `const { ${titleImport} } = require('intended/compat'); ` : `import { ${titleImport} } from 'intended/compat'; `
  const importLine = formatImport + (cjs ? `const { ${names.join(', ')} } = require('intended')` : `import { ${names.join(', ')} } from 'intended'`)
  const mockImport = cjs ? `const { mock${mocks.globalName === 'mock' ? '' : `: ${mocks.globalName}`} } = require('node:test')` : `import { mock${mocks.globalName === 'mock' ? '' : ` as ${mocks.globalName}`} } from 'node:test'`
  const assertImport = cjs ? "const assert = require('node:assert')" : "import assert from 'node:assert'"
  const registry = mocks.reset && (cjs ? `const { createMockRegistry${mocks.reset.create === 'createMockRegistry' ? '' : `: ${mocks.reset.create}`} } = require('intended/compat')`
    : `import { createMockRegistry${mocks.reset.create === 'createMockRegistry' ? '' : ` as ${mocks.reset.create}`} } from 'intended/compat'`)
  const header = [importLine, ...(registry ? [registry] : []), ...(chai.used ? [assertImport] : []), ...(mocks.global ? [mockImport] : []), ...[...loopCounters.values()].map((name) => `let ${name} = 0`), ...root.decls].join('\n')
  edits.push({ start: insertAt, end: insertAt, text: insertAt ? `\n${header}` : `${header}\n` })
  edits.push(...leafEdits.filter((m) => !edits.some((e) => e.start <= m.start && e.end >= m.end)))

  let code = source
  for (const e of edits.sort((a, b) => b.start - a.start || b.end - a.end)) code = code.slice(0, e.start) + e.text + code.slice(e.end)
  code = code.replace(/^\n+/, '')
  return { code, notes: notes.sort((a, b) => a.line - b.line), changed: true }
}

/** Indents a body moved one level deeper, unless that would change a multi-line template literal. */
function reindent(fn: Fn, text: string): string {
  let multiline = false
  const walk = (n: ts.Node): void => {
    if ((ts.isTemplateExpression(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.getText().includes('\n')) multiline = true
    ts.forEachChild(n, walk)
  }
  walk(fn)
  return multiline ? text : text.split('\n').map((l, i) => (i && l ? `  ${l}` : l)).join('\n')
}

/** The module an import or top-level `require` statement loads. */
function moduleOf(stmt: ts.Statement): string | undefined {
  if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) return stmt.moduleSpecifier.text
  const expr = ts.isVariableStatement(stmt) ? stmt.declarationList.declarations[0]?.initializer : ts.isExpressionStatement(stmt) ? stmt.expression : undefined
  let call = expr
  while (call && ts.isPropertyAccessExpression(call)) call = call.expression
  if (call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === 'require') {
    const arg = call.arguments[0]
    if (arg && ts.isStringLiteral(arg)) return arg.text
  }
  return undefined
}

/** True when an import or require binds `expect` from a non-framework module (chai, a helper). */
function declaresExpect(stmt: ts.Statement): boolean {
  let found = false
  const walk = (n: ts.Node): void => {
    if ((ts.isImportSpecifier(n) || ts.isBindingElement(n) || ts.isVariableDeclaration(n) || ts.isImportClause(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === 'expect') found = true
    ts.forEachChild(n, walk)
  }
  walk(stmt)
  return found
}

/** Test files are renamed to `*.intent.*` so Intended discovers them: `a.test.ts` → `a.intent.ts`, `test/a.js` → `test/a.intent.js`. */
export function intentFileName(file: string): string {
  if (/\.intent\.[cm]?[jt]sx?$/.test(file)) return file
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) return file.replace(/\.(test|spec)\.([cm]?[jt]sx?)$/, '.intent.$2')
  return file.replace(/\.([cm]?[jt]sx?)$/, '.intent.$1')
}
