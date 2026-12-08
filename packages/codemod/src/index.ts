import ts from 'typescript'

export type Note = { line: number; message: string }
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
type Suite = { labels: string[]; mode: Mode; timeout?: string; env?: string; each?: string; ctx?: string; beforeEach: string[]; afterEach: string[]; decls: string[] }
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
export function transform(source: string, fileName = 'file.ts'): Result {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const typed = /\.[cm]?tsx?$/.test(fileName)
  const edits: Edit[] = []
  const notes: Note[] = []
  const used = new Set<string>()
  const envNames = new Set<string>()
  const counters: Record<string, number> = {}
  const nextName = (base: string) => `${base}${(counters[base] = (counters[base] ?? 0) + 1)}`
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
  const note = (node: ts.Node, message: string) => notes.push({ line: lineOf(node), message })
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

  /** Mocha `this.x()` calls inside a test or hook body: options, removals, notes. */
  const thisCalls = (fn: Fn, where: 'test' | 'hook') => {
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
          if (where === 'hook') note(stmt, 'this.timeout() in a hook was removed: hooks share the intent timeout (or set `timeout` in the config)')
        } else if (stmt && method === 'slow') {
          local.push({ start: stmt.getFullStart(), end: stmt.getEnd(), text: '' })
        } else if (stmt && method === 'retries') {
          local.push({ start: stmt.getFullStart(), end: stmt.getEnd(), text: '' })
          note(stmt, 'this.retries() was removed: use --retries or config `retries`')
        } else if (stmt && method === 'skip' && where === 'test') {
          local.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: 'return' })
          note(stmt, 'this.skip() became `return`: the intent now passes instead of being skipped. Prefer intent.skip or a tag')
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
  const fnText = (fn: Fn, local: Edit[], ctx?: string) => {
    const start = fn.getStart(sf)
    const isThis = (p: ts.ParameterDeclaration) => ts.isIdentifier(p.name) && p.name.text === 'this'
    if (ctx && typed && !fn.parameters.some(isThis))
      local = [...local, { start: fn.parameters.pos, end: fn.parameters.pos, text: `this: any${fn.parameters.length ? ', ' : ''}` }]
    let text = fn.getText(sf)
    for (const e of [...local].sort((a, b) => b.start - a.start)) text = text.slice(0, e.start - start) + e.text + text.slice(e.end - start)
    const done = fn.parameters.some((p) => !isThis(p))
    if (!done) return ctx ? `${text}.bind(${ctx})` : text
    const err = typed ? 'err?: unknown' : 'err'
    const call = ctx ? `(${text}).call(${ctx}, ` : `(${text})(`
    return `() => new Promise${typed ? '<void>' : ''}((resolve, reject) => ${call}(${err}) => (err ? reject(err) : resolve())))`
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
      const { local, shared } = thisCalls(fn, 'hook')
      edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: `const ${name} = ${fnText(fn, local, shared ? ctxFor(chain) : undefined)}` })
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
      edits.push({ start: bodyStart, end: bodyStart, text: `\n${suite.decls.join('\n').split('\n').map((l) => indent + l).join('\n')}` })
    }
  }

  const root: Suite = { labels: [], mode: undefined, beforeEach: [], afterEach: [], decls: [] }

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
    if (lone) suite.decls.push(`const ${suite.each} = step('the beforeEach hooks', () => ${levels[0]!.beforeEach[0]}())`)
    else {
      const lines = levels.flatMap((s) => [
        ...s.beforeEach.map((n) => `  await ${n}()`),
        // Mocha runs afterEach hooks inner suite first, in declaration order: register LIFO.
        ...[...s.afterEach].reverse().map((n) => `  t.cleanup(() => ${n}())`),
      ])
      const cleanups = levels.some((s) => s.afterEach.length)
      suite.decls.push(`const ${suite.each} = step('the beforeEach hooks', async (${cleanups ? '_, t' : ''}) => {\n${lines.join('\n')}\n})`)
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

  const convertCall = (call: ts.CallExpression, stack: Suite[]): boolean => {
    const callee = call.expression
    if (ts.isCallExpression(callee) && ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === 'each') {
      const owner = callee.expression.expression
      if (!ts.isIdentifier(owner) || !(TEST.has(owner.text) || SUITE.has(owner.text))) return false
      note(call, `${owner.text}.each: rewrite as intent.each(rows)('title $key', (it, row) => it.then(...))`)
      const target = ts.isExpressionStatement(call.parent) ? call.parent : call
      edits.push({ start: target.getStart(sf), end: target.getEnd(), text: commented(`${owner.text}.each is not converted. Use intent.each.`, target.getText(sf)) })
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
      if (!ts.isBlock(fn.body)) return visit(fn.body, [...stack, suite]), true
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
    const titleText = title?.getText(sf) ?? "''"
    const mode = parent.mode === 'skip' || modifier === 'skip' ? 'skip' : modifier === 'only' || parent.mode === 'only' ? 'only' : modifier
    const target = ts.isExpressionStatement(call.parent) ? call.parent : call
    const end = target === call ? call.getEnd() : target.getEnd()
    const tail = target === call ? '' : source.slice(call.getEnd(), target.getEnd())

    if (!isFn(fn) || mode === 'todo') {
      used.add('intent')
      edits.push({ start: call.getStart(sf), end: call.getEnd(), text: `intent.todo(${titleText})` })
      return true
    }
    const { timeout, local, shared } = thisCalls(fn, 'test')
    const ms = timeout ?? (third && ts.isNumericLiteral(third) ? third.text : undefined) ?? parent.timeout
    const opts = ms ? `, { timeout: ${ms} }` : ''
    const body = fnText(fn, local, shared ? ctxFor(stack) : undefined)
    const head = `intent${mode ? `.${mode}` : ''}`
    used.add('intent')

    const envs = stack.filter((s) => s.env).map((s) => s.env!)
    const each = eachStep(stack)
    if (!envs.length && !each) {
      edits.push({ start: call.getStart(sf), end, text: `${head}(${titleText}${opts}, ${body})${tail}` })
      return true
    }
    const pad = `${indentOf(target)}  `
    const steps = [...envs, ...(each ? [each] : [])].map((name, i) => `.${i ? 'and' : 'given'}(${name})`)
    steps.push(`.then(${titleText}, ${reindent(fn, body)})`)
    edits.push({ start: call.getStart(sf), end, text: `${head}(${titleText}${opts})\n${steps.map((s) => pad + s).join('\n')}${tail}` })
    return true
  }

  visitSuiteBody(sf.statements, [root], undefined)
  if (!tests) return { code: source, notes: [], changed: false }

  if (source.match(/\bexpect\s*\(/) && !ownExpect) used.add('expect')
  const names = [...used].sort()
  const importLine = cjs ? `const { ${names.join(', ')} } = require('intended')` : `import { ${names.join(', ')} } from 'intended'`
  const header = [importLine, ...root.decls].join('\n')
  edits.push({ start: insertAt, end: insertAt, text: insertAt ? `\n${header}` : `${header}\n` })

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
