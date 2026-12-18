import ts from 'typescript'

const TEST = /^(it|test)(\.(skip|only))?$/
type Fn = ts.ArrowFunction | ts.FunctionExpression
const isFn = (n: ts.Node | undefined): n is Fn => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n))

/**
 * A node:test test whose body only runs subtests, `t.test(title, fn)`, directly or inside loops, is a suite in all but
 * name: it becomes `describe(title, () => ...)` with `test(title, fn)` children, which the normal conversion turns into
 * a feature of intents. A body that does anything else with `t` (hooks, state, assertions between subtests) is left
 * alone; the conversion reports its subtests. Returns undefined when nothing changes. Nested subtests take one pass
 * each, so the caller repeats until it returns undefined.
 */
export function subtestSuites(source: string, fileName: string): string | undefined {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  if (!sf.statements.some((s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === 'node:test')) return undefined
  const edits: { start: number; end: number; text: string }[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && TEST.test(n.expression.getText(sf)) && n.arguments.length === 2) {
      const arg = n.arguments[1]
      const fn = isFn(arg) ? arg : undefined
      const context = fn && fn.parameters.length === 1 && ts.isIdentifier(fn.parameters[0]!.name) ? fn.parameters[0]!.name.text : undefined
      const subtests: ts.CallExpression[] = []
      if (fn && context && ts.isBlock(fn.body) && fn.body.statements.length && fn.body.statements.every((s) => onlySubtests(s, context, subtests))) {
        const callee = n.expression
        const base = ts.isPropertyAccessExpression(callee) ? callee.expression : callee
        edits.push({ start: base.getStart(sf), end: base.getEnd(), text: 'describe' })
        edits.push({ start: fn.getStart(sf), end: fn.body.getStart(sf), text: '() => ' })
        for (const sub of subtests) {
          const start = ts.isAwaitExpression(sub.parent) ? sub.parent.getStart(sf) : sub.getStart(sf)
          edits.push({ start, end: sub.expression.getEnd(), text: 'test' })
        }
        return
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  if (!edits.length) return undefined
  let code = source
  for (const e of edits.sort((a, b) => b.start - a.start)) code = code.slice(0, e.start) + e.text + code.slice(e.end)
  return code
}

/** A statement that only runs subtests through `context`, collecting them; loop headers must not use `context`. */
function onlySubtests(stmt: ts.Statement, context: string, subtests: ts.CallExpression[]): boolean {
  if (ts.isBlock(stmt)) return stmt.statements.length > 0 && stmt.statements.every((s) => onlySubtests(s, context, subtests))
  if (ts.isForOfStatement(stmt) || ts.isForInStatement(stmt) || ts.isForStatement(stmt)) {
    const header = ts.isForStatement(stmt) ? [stmt.initializer, stmt.condition, stmt.incrementor] : [stmt.initializer, stmt.expression]
    return !header.some((h) => h && mentions(h, context)) && onlySubtests(stmt.statement, context, subtests)
  }
  if (!ts.isExpressionStatement(stmt)) return false
  const expr = ts.isAwaitExpression(stmt.expression) ? stmt.expression.expression : stmt.expression
  if (!ts.isCallExpression(expr) || expr.arguments.length !== 2 || !isFn(expr.arguments[1])) return false
  const callee = expr.expression
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) || callee.expression.text !== context || callee.name.text !== 'test') return false
  // The title may use loop variables, never the parent's context; the child declares its own.
  if (mentions(expr.arguments[0]!, context)) return false
  const child = expr.arguments[1] as Fn
  if (!child.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === context) && mentions(child, context)) return false
  subtests.push(expr)
  return true
}

const mentions = (node: ts.Node, name: string): boolean => {
  let found = false
  const walk = (n: ts.Node) => {
    if (found) return
    if (ts.isIdentifier(n) && n.text === name && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) found = true
    else ts.forEachChild(n, walk)
  }
  walk(node)
  return found
}
