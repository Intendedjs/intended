import ts from 'typescript'
import type { Note } from './index.ts'

const SUITE = /^(describe|context|suite)(\.(skip|only))?$/
const TEST = /^(it|test|specify)(\.(skip|only|concurrent))?$/
/** The reasons the table conversion gives up on rows a loop can still run. */
const LOOPABLE = /the rows mix shapes or are not literals|the rows are not an array literal in this file|the title has placeholders the rows do not fill/

/**
 * `describe.each(rows)(title, fn)` (and `test.each` whose rows are not a static table) as a plain loop around an ordinary
 * `describe`/`test`, so the normal conversion handles what is inside. Rows spread into the parameters as in Vitest and
 * Jest: an array row is the argument list, anything else is the one argument. The rewrite keeps every line where it
 * was, so the notes of later passes still count source lines. Titles format their values with `format` from node:util, which the
 * caller imports under the returned name. Returns undefined when there is nothing to loop.
 */
export function loopEach(source: string, fileName: string, notes: Note[], format?: string): { code: string; format?: string } | undefined {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const edits: { start: number; end: number; text: string }[] = []
  let found: ts.CallExpression | undefined
  const visit = (n: ts.Node): void => {
    if (found) return
    if (ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) && ts.isCallExpression(n.expression.expression)) {
      const call = n.expression
      const inner = call.expression as ts.CallExpression
      const access = inner.expression
      if (ts.isPropertyAccessExpression(access) && access.name.text === 'each' && inner.arguments.length === 1) {
        const owner = access.expression.getText(sf)
        const [title, fn] = call.arguments
        const loopable = SUITE.test(owner) || TEST.test(owner) && notes.some((x) => x.line === lineOf(call) && LOOPABLE.test(x.message))
        if (loopable && title && ts.isStringLiteralLike(title) && fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && !fn.parameters.some((p) => p.name.getText(sf) === 'this')) {
          found = call
          return
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  if (!found) return undefined

  const call = found
  const inner = call.expression as ts.CallExpression
  const owner = (inner.expression as ts.PropertyAccessExpression).expression.getText(sf)
  const rows = inner.arguments[0]!
  const title = call.arguments[0] as ts.StringLiteralLike
  const fn = call.arguments[1] as ts.ArrowFunction | ts.FunctionExpression
  const params = fn.parameters.map((p) => p.getText(sf))
  const literal = ts.isArrayLiteralExpression(rows) && rows.elements.length > 0
  const arrays = literal && rows.elements.every(ts.isArrayLiteralExpression)
  const singles = literal && !rows.elements.some((e) => ts.isArrayLiteralExpression(e) || ts.isSpreadElement(e))
  // Duplicate titles are a load error in Intended, so unless the rows' titles are provably distinct, add the row index.
  const indexed = /%#|%\$|\$#/.test(title.text)
  const counted = indexed || !distinctTitles(title.text, literal ? rows.elements : undefined, sf)
  const titleSource = counted && !indexed ? `${title.text} [%#]` : title.text
  const loopVar = arrays ? 'args' : singles ? 'arg' : 'row'
  // The rows stay where they are. Literal rows keep their tuple types with `as const`; others use the runtime rule.
  const head = `for (const ${counted ? `[index, ${loopVar}]` : loopVar} of ${counted ? '(' : ''}`
  const afterRows = `${literal ? ' as const' : ''}${counted ? ').entries()' : ''}) {`
  const argsDecl = arrays || singles ? '' : 'const args = Array.isArray(row) ? row : [row]; '
  const arg = (i: number) => singles ? (i === 0 ? 'arg' : 'undefined') : `args[${i}]`
  const decl = !params.length ? '' : singles && params.length === 1 && !params[0]!.startsWith('...') ? `const ${params[0]} = arg; ` : `const [${params.join(', ')}] = ${singles ? '[arg]' : 'args'}; `
  const fnHead = `${fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}() => {`

  edits.push({ start: call.getStart(sf), end: rows.getStart(sf), text: head })
  edits.push({ start: rows.getEnd(), end: title.getStart(sf), text: `${afterRows} ${argsDecl}${owner}(` })
  // A name the file does not use, kept across passes; the caller imports it from node:util.
  let name = format ?? 'formatTitle'
  for (let n = 2; !format && new RegExp(`\\b${name}\\b`).test(source); n++) name = `formatTitle${n}`
  const titleText = template(titleSource, arg, name)
  edits.push({ start: title.getStart(sf), end: title.getEnd(), text: titleText })
  if (ts.isBlock(fn.body)) {
    edits.push({ start: fn.getStart(sf), end: fn.body.getStart(sf) + 1, text: `${fnHead} ${decl}` })
  } else {
    edits.push({ start: fn.getStart(sf), end: fn.body.getStart(sf), text: `${fnHead} ${decl}return (` })
    edits.push({ start: fn.body.getEnd(), end: fn.body.getEnd(), text: ') }' })
  }
  edits.push({ start: call.getEnd(), end: call.getEnd(), text: ' }' })
  let code = source
  for (const e of edits.sort((a, b) => b.start - a.start)) code = code.slice(0, e.start) + e.text + code.slice(e.end)
  return { code, format: titleText.includes(`${name}(`) ? name : format }
}

/**
 * Vitest/Jest printf-style titles as a template literal over the row's arguments. Each placeholder goes through
 * `util.format`, as Jest's titles do, so `5` and `5n` or two objects get different titles.
 */
function template(text: string, arg: (i: number) => string, format: string): string {
  let i = 0
  const body = text.replace(/[`\\]|\$\{|%[sdifjoOpc#$%]|\$#|\$([A-Za-z_]\w*(?:\.\w+)*)/g, (m, path: string | undefined) => {
    if (m === '`' || m === '\\' || m === '${') return `\\${m}`
    if (path) return `\${${format}('%s', ${arg(0)}?.${path.split('.').join('?.')})}`
    if (m === '%%') return '%'
    if (m === '%#' || m === '$#') return '${index}'
    if (m === '%$') return '${index + 1}'
    if (m === '%c') return ''
    return `\${${format}('${m === '%p' ? '%O' : m}', ${arg(i++)})}`
  })
  return `\`${body}\``
}

/** Every row's title differs: the placeholders only read primitive literals, and no two rows give the same ones. */
function distinctTitles(title: string, rows: readonly ts.Expression[] | undefined, sf: ts.SourceFile): boolean {
  if (!rows) return false
  const used = (title.replace(/%%/g, '').match(/%[sdifjoOp]/g) ?? []).length
  const paths = [...title.matchAll(/\$([A-Za-z_]\w*)\b(?!\.)/g)].map((m) => m[1]!)
  if (paths.length !== (title.match(/\$[A-Za-z_]/g) ?? []).length) return false
  if (!used && !paths.length) return rows.length < 2
  const literal = (e: ts.Node | undefined): e is ts.Expression => !!e && (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e) || ts.isBigIntLiteral(e) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(e.kind) || ts.isIdentifier(e) && e.text === 'undefined' ||
    ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand))
  const prop = (row: ts.Expression, name: string) => ts.isObjectLiteralExpression(row) && !row.properties.some(ts.isSpreadAssignment)
    ? row.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(sf).replace(/^['"]|['"]$/g, '') === name)?.initializer
    : undefined
  const keys = new Set<string>()
  for (const row of rows) {
    // Placeholders past a row's values all read undefined, so only the row's own values tell titles apart.
    const values = ts.isArrayLiteralExpression(row) ? row.elements.slice(0, used) : used ? [row] : []
    const props = paths.map((p) => prop(row, p))
    const args = [...values, ...props]
    if (props.some((p) => !p) || !args.every(literal)) return false
    // The value, not its spelling: 'a' and "a" format the same.
    keys.add(JSON.stringify(args.map((a) => ts.isStringLiteralLike(a) ? `s${a.text}` : `v${a.getText(sf)}`)))
  }
  return keys.size === rows.length
}
