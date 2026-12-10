import ts from 'typescript'

/** Tagged table headers and interpolation cells, without evaluating project code. */
export function templateTable(tpl: ts.TemplateLiteral, sf: ts.SourceFile, indent?: string): { text: string; keys: Set<string> } | undefined {
  if (!ts.isTemplateExpression(tpl)) return undefined
  const names = tpl.head.text.split('|').map(n => n.trim())
  if (!names.length || !names.every(n => /^[A-Za-z_$][\w$]*$/.test(n)) || new Set(names).size !== names.length) return undefined
  const cells = tpl.templateSpans.map(span => ts.isBinaryExpression(span.expression) && span.expression.operatorToken.kind === ts.SyntaxKind.CommaToken
    ? `(${span.expression.getText(sf)})` : span.expression.getText(sf))
  if (cells.length % names.length || !tpl.templateSpans.every(span => /^[\s|]*$/.test(span.literal.text))) return undefined
  const rows: string[] = []
  for (let i = 0; i < cells.length; i += names.length) rows.push(`{ ${names.map((name, j) => `${name === '__proto__' ? "['__proto__']" : name}: ${cells[i + j]}`).join(', ')} }`)
  const text = indent === undefined ? `[${rows.join(', ')}]` : `[\n${rows.map(row => `${indent}  ${row},`).join('\n')}\n${indent}]`
  return { text, keys: new Set(names) }
}
