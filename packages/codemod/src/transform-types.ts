import ts from 'typescript'

/**
 * Whether Node's type stripping rejects this file: a runtime `enum`, a `namespace` with values, a constructor parameter
 * property or `import x = …`. Intended runs such files with `transformTypes: true`.
 */
export function needsTransformTypes(source: string, fileName: string): boolean {
  if (!/\benum\b|\bnamespace\b|\bmodule\b|\bconstructor\b|\bimport\s+[\w$]+\s*=/.test(source)) return false
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const ambient = (n: ts.Node) => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
  const found = (n: ts.Node): boolean => {
    if (ambient(n)) return false
    if (ts.isEnumDeclaration(n)) return true
    if (ts.isModuleDeclaration(n)) return instantiated(n)
    if (ts.isImportEqualsDeclaration(n)) return !n.isTypeOnly
    if (ts.isParameter(n) && ts.isConstructorDeclaration(n.parent) && ts.getModifiers(n)?.length) return true
    return ts.forEachChild(n, found) ?? false
  }
  // A namespace holding only types (and namespaces of types) is erased; any value needs the transform.
  const instantiated = (n: ts.ModuleDeclaration): boolean => !n.body ? false : ts.isModuleDeclaration(n.body) ? instantiated(n.body)
    : ts.isModuleBlock(n.body) && n.body.statements.some((s) => ts.isModuleDeclaration(s) ? instantiated(s) : !ts.isInterfaceDeclaration(s) && !ts.isTypeAliasDeclaration(s))
  return found(sf)
}
