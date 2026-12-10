import ts from 'typescript'
import { format as formatLiteral } from 'node:util'
import type { Anchored, Note } from './index.ts'
import { templateTable } from './template-table.ts'

const SUITE = /^(describe|context|suite)(\.(skip|only))?$/
const TEST = /^(it|test|specify)(\.(skip|only|concurrent))?$/
/** The reasons the table conversion gives up on rows a loop can still run. */
const LOOPABLE = /the rows mix shapes or are not literals|the rows are not an array literal in this file|the title has placeholders the rows do not fill/

/**
 * `describe.each(rows)(title, fn)` (and `test.each` whose rows are not a static table) as a plain loop around an ordinary
 * `describe`/`test`, so the normal conversion handles what is inside. Rows spread into the parameters as in Vitest and
 * Jest: an array row is the argument list, anything else is the one argument. The caller reparses each rewrite before
 * reporting notes in the converted file. Titles format their values with `format` from node:util, which the
 * caller imports under the returned name. Returns undefined when there is nothing to loop.
 */
/** Starts each loop made from a table, so the later passes know its titles already come from the rows. */
export const MARK = '/* .each table */'

export function loopEach(source: string, fileName: string, notes: Note[], format?: string): { code: string; format?: string; note?: Anchored } | undefined {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const edits: { start: number; end: number; text: string }[] = []
  let found: ts.CallExpression | undefined
  const visit = (n: ts.Node): void => {
    if (found) return
    if (ts.isExpressionStatement(n) && ts.isCallExpression(n.expression)) {
      const call = n.expression
      const inner = call.expression
      const access = ts.isCallExpression(inner) ? inner.expression : ts.isTaggedTemplateExpression(inner) ? inner.tag : undefined
      if (access && ts.isPropertyAccessExpression(access) && access.name.text === 'each'
        && (ts.isTaggedTemplateExpression(inner) || ts.isCallExpression(inner) && inner.arguments.length === 1)) {
        const owner = access.expression.getText(sf)
        const [title, fn] = call.arguments
        const loopable = SUITE.test(owner) || TEST.test(owner) && notes.some(x => x.line === lineOf(call) && LOOPABLE.test(x.message))
        const readable = !ts.isTaggedTemplateExpression(inner) || templateTable(inner.template, sf)
        if (loopable && readable && title && fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
          && !fn.parameters.some(p => p.name.getText(sf) === 'this')) {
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
  const inner = call.expression as ts.CallExpression | ts.TaggedTemplateExpression
  const tagged = ts.isTaggedTemplateExpression(inner)
  const access = (tagged ? inner.tag : inner.expression) as ts.PropertyAccessExpression
  const owner = access.expression.getText(sf)
  const rows = tagged ? inner.template : inner.arguments[0]!
  const title = call.arguments[0]!
  const fn = call.arguments[1] as ts.ArrowFunction | ts.FunctionExpression
  const typed = /\.[cm]?tsx?$/.test(fileName)
  const table = tagged ? templateTable(inner.template, sf)! : undefined
  let rowsText = table?.text ?? rows.getText(sf)
  // Keep following source lines stable, including when a tagged table is compacted into object rows.
  if (table) rowsText = '\n'.repeat(Math.max(0, rows.getText(sf).split('\n').length - rowsText.split('\n').length)) + rowsText
  const rowSource = table ? ts.createSourceFile(fileName, `const rows = ${table.text}`, ts.ScriptTarget.Latest, true) : sf
  const rowArray = table ? ((rowSource.statements[0] as ts.VariableStatement).declarationList.declarations[0]!.initializer!) : rows
  const literal = ts.isArrayLiteralExpression(rowArray) && rowArray.elements.length > 0
  const arrays = literal && rowArray.elements.every(ts.isArrayLiteralExpression)
  const singles = !!table || literal && !rowArray.elements.some(e => ts.isArrayLiteralExpression(e) || ts.isSpreadElement(e))
  const taken = new Set(source.match(/[A-Za-z_$][\w$]*/g))
  const fresh = (base: string) => {
    let name = base
    for (let n = 2; taken.has(name); n++) name = `${base}${n}`
    taken.add(name)
    return name
  }
  const index = fresh('index')
  const args = fresh('args')
  const loopVar = arrays ? args : fresh(singles ? 'arg' : 'row')
  const dynamic = !ts.isStringLiteralLike(title)
  const indexed = !dynamic && (tagged ? /\$#/ : /%#|%\$|\$#/).test(title.text.replace(/%%/g, ''))
  const proofTitle = !dynamic && tagged ? title.text.replace(/%[sdifjoOpc#$%]/g, '') : !dynamic ? title.text : ''
  const counted = dynamic || indexed || !distinctTitles(proofTitle, literal ? rowArray.elements : undefined, rowSource)
  // Function parameter annotations are not valid in destructuring binding elements.
  const params = fn.parameters.map(p => `${p.dotDotDotToken ? '...' : ''}${p.name.getText(sf)}${p.initializer ? ` = ${p.initializer.getText(sf)}` : ''}`)
  const decl = !params.length ? '' : singles && params.length === 1 && !params[0]!.startsWith('...')
    ? `const ${fn.parameters[0]!.name.getText(sf)} = ${fn.parameters[0]!.initializer ? `${loopVar} === undefined ? (${fn.parameters[0]!.initializer!.getText(sf)}) : ` : ''}${loopVar}; ` : `const [${params.join(', ')}] = ${singles ? `[${loopVar}]` : args}; `
  const argsDecl = arrays || singles ? '' : `const ${args} = Array.isArray(${loopVar}) ? ${loopVar} : [${loopVar}]; `
  const name = format ?? fresh('eachTitle')
  const captured = dynamic || call.arguments.length > 2
  const rowName = captured ? fresh('tableRows') : undefined
  const titleName = dynamic ? fresh('tableTitle') : undefined
  const extras = call.arguments.slice(2).map(() => fresh('tableOption'))
  const prefix = captured ? `{ const ${rowName} = ${rowsText}${typed && literal ? ' as const' : ''}; ${titleName ? `const ${titleName} = ${title.getText(sf)}; if (typeof ${titleName} !== 'string') throw new TypeError('table title must resolve to a string'); ` : ''}${extras.map((extra, i) => SUITE.test(owner) ? `void (${call.arguments[i + 2]!.getText(sf)}); ` : ts.isNumericLiteral(call.arguments[i + 2]!) ? '' : `const ${extra} = ${call.arguments[i + 2]!.getText(sf)}; `).join('')}` : ''
  const options = [tagged && 'tagged: true', (dynamic || counted && !indexed) && 'number: true'].filter(Boolean).join(', ')
  const titleText = `${name}(${dynamic ? titleName : `'${JSON.stringify(title.text).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`}, ${singles ? `[${loopVar}]` : args}${counted ? `, ${index}` : options ? ', 0' : ''}${options ? `, { ${options} }` : ''})`
  const iterable = rowName ?? `${rowsText}${typed && literal ? ' as const' : ''}`
  const head = `${prefix}${MARK}for (const ${counted ? `[${index}, ${loopVar}]` : loopVar} of ${counted ? `(${iterable}).entries()` : iterable}) { ${argsDecl}${owner}(${titleText}, `
  const fnHead = `${fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? 'async ' : ''}() => { ${decl}`
  const body = ts.isBlock(fn.body) ? source.slice(fn.body.getStart(sf) + 1, fn.body.getEnd()) : `return (${fn.body.getText(sf)}) }`
  const replacement = `${head}${fnHead}${body}${extras.length && !SUITE.test(owner) ? `, ${extras.map((extra, i) => ts.isNumericLiteral(call.arguments[i + 2]!) ? call.arguments[i + 2]!.getText(sf) : extra).join(', ')}` : ''}) }${captured ? ' }' : ''}`
  edits.push({ start: call.getStart(sf), end: call.getEnd(), text: replacement })
  let code = source
  for (const e of edits.sort((a, b) => b.start - a.start)) code = code.slice(0, e.start) + e.text + code.slice(e.end)
  // Duplicate titles are an error in Intended, so rows that could share one are told apart by their index, as Vitest's %# would.
  const note: Anchored | undefined = indexed ? undefined : dynamic || counted
    ? { line: sf.getLineAndCharacterOfPosition(call.getStart(sf)).line + 1, info: true, anchor: `${MARK}for (const [${index}, ${loopVar}] of`, message: `${owner}.each: rows could give the same title${dynamic ? '' : ` "${title.text}"`}; each title ends with [row index] because Intended ids come from titles and duplicates are an error` }
    : undefined
  return { code, format: titleText.includes(`${name}(`) ? name : format, note }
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
  const unwrap = (value: ts.Expression) => { while (ts.isParenthesizedExpression(value)) value = value.expression; return value }
  const prop = (row: ts.Expression, name: string) => ts.isObjectLiteralExpression(row) && !row.properties.some(ts.isSpreadAssignment)
    ? row.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(sf).replace(/^['"]|['"]$/g, '') === name)?.initializer
    : undefined
  const keys = new Set<string>()
  for (const row of rows) {
    // Placeholders past a row's values all read undefined, so only the row's own values tell titles apart.
    const values = (ts.isArrayLiteralExpression(row) ? row.elements.slice(0, used) : used ? [row] : []).map(unwrap)
    const props = paths.map((p) => { const value = prop(row, p); return value ? unwrap(value) : undefined })
    const args = [...values, ...props]
    if (props.some((p) => !p) || !args.every(literal)) return false
    const value = (node: ts.Expression | undefined): unknown => {
      if (!node || ts.isIdentifier(node)) return undefined
      if (ts.isStringLiteralLike(node)) return node.text
      if (ts.isNumericLiteral(node)) return Number(node.text.replaceAll('_', ''))
      if (ts.isBigIntLiteral(node)) return BigInt(node.text.slice(0, -1).replaceAll('_', ''))
      if (ts.isPrefixUnaryExpression(node)) return -Number((node.operand as ts.NumericLiteral).text.replaceAll('_', ''))
      return node.kind === ts.SyntaxKind.NullKeyword ? null : node.kind === ts.SyntaxKind.TrueKeyword
    }
    let index = 0
    try {
      // Compare the rendered titles: %i truncation and alternate numeric spellings can collide.
      keys.add(title.replace(/%[sdifjoOpc%]|\$([A-Za-z_]\w*)/g, (token, name: string | undefined) => {
        if (name) {
          const field = prop(row, name)
          return formatLiteral('%s', value(field ? unwrap(field) : undefined))
        }
        if (token === '%%') return '%'
        if (token === '%c') return ''
        return formatLiteral(token === '%p' ? '%O' : token, value(values[index++]))
      }))
    } catch { return false }
  }
  return keys.size === rows.length
}
