import ts from 'typescript'

/**
 * File-level `vi.mock(path, factory)` / `jest.mock(path, factory)` as `mockImport` (ADR 0006). Vitest and Jest hoist
 * these mocks above the imports. Hoisted setup runs first, then each factory runs once into a const; the file's
 * project-local imports load in one mockImport generation that sees those mocks; and imports of a mocked module bind
 * to its const, so assertions on its spies keep working. Anything this cannot do exactly converts nothing, and the
 * mock calls stay TODOs.
 */
export function hoistModuleMocks(source: string, fileName: string): string | undefined {
  if (!/\b(?:(vi|jest)\.mock|vi\.hoisted)\s*\(/.test(source)) return undefined
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const imports = sf.statements.filter(ts.isImportDeclaration)
  // ESM only: top-level await, and no require.
  if (!imports.length || /\brequire\s*\(/.test(source)) return undefined
  const text = (n: ts.Node) => n.getText(sf)
  const mockCall = (n: ts.Node, name: string): n is ts.CallExpression => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
    && /^(vi|jest)$/.test(text(n.expression.expression)) && n.expression.name.text === name

  // Every module mock in the file must be a top-level statement with a literal path and an optional factory.
  type Mock = { statement: ts.Statement; path: string; kind: string; factory?: ts.ArrowFunction | ts.FunctionExpression }
  const found: Mock[] = []
  let unsupported = false
  const setup = new Map<ts.Statement, ts.CallExpression>()
  for (const statement of sf.statements) {
    const expression = ts.isExpressionStatement(statement) ? statement.expression
      : ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1
        ? statement.declarationList.declarations[0]!.initializer : undefined
    const call = expression && ts.isAwaitExpression(expression) ? expression.expression : expression
    if (call && mockCall(call, 'hoisted') && text(call.expression) === 'vi.hoisted'
      && call.arguments.length === 1 && (ts.isArrowFunction(call.arguments[0]!) || ts.isFunctionExpression(call.arguments[0]!))
      && (call.arguments[0] as ts.ArrowFunction).parameters.length === 0) setup.set(statement, call)
  }
  const options = { noResolve: true, noLib: true, allowJs: true }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = name => name === fileName ? sf : undefined
  const checker = ts.createProgram([fileName], options, host).getTypeChecker()
  const statementOf = (n: ts.Node): ts.Node => n.parent && n.parent !== sf ? statementOf(n.parent) : n
  // Hoisted callbacks and factories may close over later bindings,
  // but reading them during factory initialization would hit the temporal dead zone.
  const checkReferences = (body: ts.Node, hoisted: boolean, deferred = false): void => {
    if (ts.isTypeNode(body)) return
    if (ts.isIdentifier(body) && !(ts.isPropertyAccessExpression(body.parent) && body.parent.name === body)
      && !(ts.isPropertyAssignment(body.parent) && body.parent.name === body)) {
      const symbol = ts.isShorthandPropertyAssignment(body.parent)
        ? checker.getShorthandAssignmentValueSymbol(body.parent) : checker.getSymbolAtLocation(body)
      for (const declaration of symbol?.declarations ?? []) {
        const statement = statementOf(declaration)
        if (statement.parent !== sf || statement === statementOf(body)) continue
        if (ts.isImportDeclaration(statement)) {
          if (!deferred && !['vitest', '@jest/globals'].includes((statement.moduleSpecifier as ts.StringLiteral).text)) unsupported = true
        } else if (setup.has(statement as ts.Statement)) {
          if (hoisted && statement.getStart(sf) >= statementOf(body).getStart(sf) && !deferred) unsupported = true
        } else if (!ts.isFunctionDeclaration(statement) && !deferred) unsupported = true
      }
    }
    ts.forEachChild(body, child => checkReferences(child, hoisted, deferred || ts.isFunctionLike(child)))
  }
  for (const call of setup.values()) ts.forEachChild(call.arguments[0]!, child => checkReferences(child, true))
  // jest.requireActual('x') calls made by the factory itself (not a nested function), which can become `await import`.
  const actuals = (factory: ts.ArrowFunction | ts.FunctionExpression): ts.CallExpression[] | undefined => {
    const calls: ts.CallExpression[] = []
    let nested = false
    const find = (n: ts.Node, inner: boolean): void => {
      if (mockCall(n, 'requireActual')) {
        if (inner || !n.arguments[0] || !ts.isStringLiteralLike(n.arguments[0])) nested = true
        else calls.push(n)
      }
      ts.forEachChild(n, (c) => find(c, inner || ts.isFunctionLike(c)))
    }
    ts.forEachChild(factory, (c) => find(c, false))
    return nested ? undefined : calls
  }
  const visit = (n: ts.Node): void => {
    if (!(mockCall(n, 'hoisted') && [...setup.values()].includes(n))
      && (mockCall(n, 'mock') || mockCall(n, 'doMock') || mockCall(n, 'unmock') || mockCall(n, 'hoisted') || mockCall(n, 'importMock') || mockCall(n, 'requireMock'))) {
      const [path, factory] = n.arguments
      const top = ts.isExpressionStatement(n.parent) && n.parent.parent === sf
      if (mockCall(n, 'mock') && top && path && ts.isStringLiteralLike(path) && n.arguments.length <= 2
        && (!factory || (ts.isArrowFunction(factory) || ts.isFunctionExpression(factory))
          && factory.parameters.length <= 1 && !/\b(vi\.importMock|jest\.requireMock)\b/.test(text(factory)) && actuals(factory) !== undefined)) {
        if (factory) ts.forEachChild(factory, child => checkReferences(child, false))
        found.push({ statement: n.parent as ts.Statement, path: path.text, kind: text((n.expression as ts.PropertyAccessExpression).expression), ...(factory ? { factory: factory as ts.ArrowFunction | ts.FunctionExpression } : {}) })
      } else unsupported = true
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  if (unsupported || (!found.length && !setup.size)) return undefined

  const taken = new Set(source.match(/[A-Za-z_$][\w$]*/g))
  const fresh = (base: string) => {
    let name = base
    for (let n = 2; taken.has(name); n++) name = `${base}${n}`
    taken.add(name)
    return name
  }
  const mocks = new Map<string, string>() // path → const name
  const lines: string[] = [...setup].map(([statement, call]) => {
    const start = call.getStart(sf) - statement.getStart(sf)
    const original = text(statement)
    return original.slice(0, start) + `(${text(call.arguments[0]!)})()` + original.slice(call.getEnd() - statement.getStart(sf)) + ';'
  })
  const auto = found.some(m => !m.factory) ? fresh('automock') : undefined
  if (auto) lines.push(`import { automock${auto === 'automock' ? '' : ` as ${auto}`} } from 'intended'`)
  for (const m of found) {
    const name = fresh(`${(m.path.split('/').at(-1) ?? 'module').replace(/\.[cm]?[jt]sx?$/, '').replace(/[^\w$]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase()).replace(/^\d/, '_$&') || 'module'}Mock`)
    mocks.set(m.path, name)
    if (!m.factory) {
      lines.push(`const ${name} = ${auto}(/* ${m.kind} automock */ await import(${JSON.stringify(m.path)}))`)
      continue
    }
    // vi.mock's factory may take importOriginal, and vi.importActual or jest.requireActual inside it read the real
    // module: all become import(), the factory async if it was not.
    const start = m.factory.getStart(sf)
    const local = actuals(m.factory)!.map((c) => ({ start: c.getStart(sf) - start, end: c.getEnd() - start, text: `(await import(${text(c.arguments[0]!)}))` }))
    const param = m.factory.parameters[0]
    if (param && !param.type && /\.[cm]?tsx?$/.test(fileName)) local.push({ start: param.getEnd() - start, end: param.getEnd() - start, text: ': () => Promise<any>' })
    let factory = text(m.factory)
    for (const e of local.sort((a, b) => b.start - a.start)) factory = factory.slice(0, e.start) + e.text + factory.slice(e.end)
    factory = factory.replace(/\bvi\.importActual\s*(<[^>]*>)?\s*\(/g, 'import(')
    if (local.length && !m.factory.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.AsyncKeyword)) factory = `async ${factory}`
    lines.push(`const ${name} = await (${factory})(${param ? `() => import(${JSON.stringify(m.path)})` : ''})`)
  }

  // Project-local value imports load in the generation; imports of a mocked module read its const.
  const edits: { start: number; end: number; text: string }[] = []
  const entries: string[] = []
  const patterns: string[] = []
  for (const decl of imports) {
    const spec = (decl.moduleSpecifier as ts.StringLiteral).text
    const clause = decl.importClause
    if (clause?.isTypeOnly) continue
    const mocked = mocks.get(spec)
    if (!mocked && !/^\.\.?\//.test(spec)) continue
    const parts: string[] = []
    let namespace: string | undefined
    if (clause?.name) parts.push(`default: ${clause.name.text}`)
    const bindings = clause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) namespace = bindings.name.text
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        if (el.isTypeOnly) continue
        parts.push(el.propertyName ? `${text(el.propertyName)}: ${el.name.text}` : el.name.text)
      }
    }
    const kept = bindings && ts.isNamedImports(bindings) && bindings.elements.some((el) => el.isTypeOnly)
      ? `import type { ${bindings.elements.filter((el) => el.isTypeOnly).map((el) => text(el).replace(/^type\s+/, '')).join(', ')} } from ${text(decl.moduleSpecifier)}` : ''
    edits.push({ start: decl.getStart(sf), end: decl.getEnd(), text: kept })
    if (mocked) {
      // The generated module's default is the mock's default, or the whole mock without one.
      const value = found.some(m => m.path === spec && !m.factory) ? `${mocked}.default` : `'default' in ${mocked} ? ${mocked}.default : ${mocked}`
      const def = clause?.name ? `const ${clause.name.text} = ${value}` : ''
      const named = parts.filter((p) => !p.startsWith('default: '))
      lines.push(...[def, namespace ? `const ${namespace} = ${mocked}` : '', named.length ? `const { ${named.join(', ')} } = ${mocked}` : ''].filter(Boolean))
      continue
    }
    entries.push(JSON.stringify(spec))
    patterns.push(namespace ?? (parts.length ? `{ ${parts.join(', ')} }` : ''))
  }
  if (entries.length) {
    const table = [...mocks].map(([path, name]) => `${JSON.stringify(path)}: ${name}`).join(', ')
    lines.push(`const [${patterns.join(', ')}] = await mockImport([${entries.join(', ')}], { ${table} })`)
  }
  for (const statement of setup.keys()) edits.push({ start: statement.getStart(sf), end: statement.getEnd(), text: '' })
  for (const m of found) edits.push({ start: m.statement.getStart(sf), end: m.statement.getEnd(), text: '' })
  // `vi.mocked(x)` only narrows types.
  const unwrap = (n: ts.Node): void => {
    const arg = mockCall(n, 'mocked') ? n.arguments[0] : undefined
    if (arg) edits.push({ start: n.getStart(sf), end: n.getEnd(), text: ts.isIdentifier(arg) || ts.isPropertyAccessExpression(arg) ? text(arg) : `(${text(arg)})` })
    else ts.forEachChild(n, unwrap)
  }
  unwrap(sf)
  const after = imports.at(-1)!.getEnd()
  edits.push({ start: after, end: after, text: `\n${lines.join('\n')}` })

  let code = source
  for (const e of edits.sort((a, b) => b.start - a.start || b.end - a.end)) code = code.slice(0, e.start) + e.text + code.slice(e.end)
  return code
}
