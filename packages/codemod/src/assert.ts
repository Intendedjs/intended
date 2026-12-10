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
  const vitestExpect = sf.statements.some(stmt => ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)
    && stmt.moduleSpecifier.text === 'vitest' && stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)
    && stmt.importClause.namedBindings.elements.some(el => el.name.text === 'expect'))
  let own = false
  const visit = (n: ts.Node): void => {
    ts.forEachChild(n, visit)
    // Vitest also exposes Chai's strict and deep equality chains.
    if (vitestExpect && ts.isPropertyAccessExpression(n) && n.name.text === 'equal') {
      let owner = n.expression
      let deep = false
      if (ts.isPropertyAccessExpression(owner) && owner.name.text === 'deep') { deep = true; owner = owner.expression }
      if (ts.isPropertyAccessExpression(owner) && owner.name.text === 'to' && ts.isCallExpression(owner.expression)
        && ts.isIdentifier(owner.expression.expression) && owner.expression.expression.text === 'expect') {
        const actual = owner.expression.arguments[0]
        const call = n.parent
        if (deep) edits.push({ start: owner.expression.getEnd(), end: n.getEnd(), text: '.toEqual' })
        else if (actual && owner.expression.arguments.length === 1 && ts.isCallExpression(call) && call.expression === n && call.arguments.length === 1) {
          const expected = call.arguments[0]!
          // Chai uses ===, whereas toBe uses Object.is (different for NaN and signed zero).
          edits.push({ start: owner.expression.getStart(sf), end: actual.getStart(sf), text: 'expect((' },
            { start: actual.getEnd(), end: expected.getStart(sf), text: ') === (' },
            { start: expected.getEnd(), end: call.getEnd(), text: ')).toBe(true)' })
        }
      }
    }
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
