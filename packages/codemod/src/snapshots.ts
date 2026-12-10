import ts from 'typescript'
import type { Note } from './index.ts'

type Edit = { start: number; end: number; text: string }

/**
 * Jest and Vitest store inline snapshots through pretty-format: strings quoted, thrown errors as `[Error: msg]`
 * (Vitest) or `"msg"` (Jest). Intended stores a string as it is and a thrown error as its message, so single-line
 * snapshots of those shapes are rewritten exactly. Anything else (objects, multi-line) gets a note to re-record.
 */
export function convertSnapshots(sf: ts.SourceFile): { edits: Edit[]; notes: Note[] } {
  const edits: Edit[] = []
  const notes: Note[] = []
  const visit = (n: ts.Node): void => {
    ts.forEachChild(n, visit)
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return
    const name = n.expression.name.text
    const arg = n.arguments[0]
    if (!/^(toMatchInlineSnapshot|toThrowErrorMatchingInlineSnapshot)$/.test(name) || !arg) return
    const text = ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg) ? arg.text.trim() : undefined
    const error = name === 'toThrowErrorMatchingInlineSnapshot'
    const value = text === undefined || text.includes('\n') ? undefined
      : error ? /^\[\w*Error: (.*)\]$/.exec(text)?.[1] ?? /^"(.*)"$/.exec(text)?.[1]
      : /^"(.*)"$/.exec(text)?.[1]
    if (value === undefined) {
      notes.push({ line: sf.getLineAndCharacterOfPosition(arg.getStart(sf)).line + 1, message: `${name}: Jest/Vitest format differs (quoted strings, Object {); run intended -u once and review the diff` })
      return
    }
    const quoted = ts.isNoSubstitutionTemplateLiteral(arg)
      ? `\`${value.replace(/[`\\]|\$\{/g, (c) => `\\${c}`)}\``
      : `'${value.replace(/[\\']/g, (c) => `\\${c}`)}'`
    edits.push({ start: arg.getStart(sf), end: arg.getEnd(), text: quoted })
  }
  visit(sf)
  return { edits, notes }
}
