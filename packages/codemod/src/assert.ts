import ts from 'typescript'
import type { Note } from './index.ts'

type Edit = { start: number; end: number; text: string }

/** Chai assert methods with the same meaning in `node:assert`; Chai's deep equality is strict. */
const SAME: Record<string, string> = {
  ok: 'ok', equal: 'equal', notEqual: 'notEqual', strictEqual: 'strictEqual', notStrictEqual: 'notStrictEqual',
  deepEqual: 'deepStrictEqual', notDeepEqual: 'notDeepStrictEqual', deepStrictEqual: 'deepStrictEqual', fail: 'fail',
}

/**
 * Vitest's `assert` (a global with `globals: true`, or imported from 'vitest') is Chai's. A file with its own `assert`
 * binding is left alone. `used` asks the caller to import `node:assert`.
 */
export function convertAssert(sf: ts.SourceFile): { edits: Edit[]; notes: Note[]; used: boolean } {
  const edits: Edit[] = []
  const notes: Note[] = []
  const refs: ts.Identifier[] = []
  let own = false
  const visit = (n: ts.Node): void => {
    ts.forEachChild(n, visit)
    if (!ts.isIdentifier(n) || n.text !== 'assert') return
    const p = n.parent
    if (ts.isImportSpecifier(p) && ts.isStringLiteral(p.parent.parent.parent.moduleSpecifier) && p.parent.parent.parent.moduleSpecifier.text === 'vitest') return
    if ((ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n) || ts.isQualifiedName(p)) return
    if (ts.isImportClause(p) || ts.isImportSpecifier(p) || ts.isNamespaceImport(p) || ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isBindingElement(p)) && p.name === n)) own = true
    else refs.push(n)
  }
  visit(sf)
  if (own || !refs.length) return { edits, notes, used: false }
  for (const ref of refs) {
    const p = ref.parent
    if (!ts.isPropertyAccessExpression(p) || p.expression !== ref) continue
    const to = SAME[p.name.text]
    if (to === undefined) notes.push({ line: sf.getLineAndCharacterOfPosition(p.getStart(sf)).line + 1, message: `Chai's assert.${p.name.text} differs from node:assert; rewrite it with expect` })
    else if (to !== p.name.text) edits.push({ start: p.name.getStart(sf), end: p.name.getEnd(), text: to })
  }
  return { edits, notes, used: true }
}
