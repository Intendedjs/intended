import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

interface Migration {
  alias: Record<string, string>
  /** The DOM the Vitest `test.environment` or Jest `testEnvironment` names, when Intended has it. */
  environment?: 'jsdom' | 'happy-dom'
  sources: string[]
  notes: string[]
  conflicts: Set<string>
}

/** Only literal regex text: regex operators and character classes cannot become Intended alias keys. */
function regexLiteral(pattern: string): string | undefined {
  let literal = ''
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!
    if (char === '\\') {
      const escaped = pattern[++i]
      if (!escaped || !'/\\.^$+?()[]{}|*'.includes(escaped)) return undefined
      literal += escaped
    } else {
      if ('.^$+?()[]{}|*'.includes(char)) return undefined
      literal += char
    }
  }
  return literal.includes('*') ? undefined : literal
}

function regexKey(pattern: string): string | undefined {
  if (!pattern.startsWith('^') || !pattern.endsWith('$')) return undefined
  if (pattern.endsWith('(.*)$')) {
    const prefix = regexLiteral(pattern.slice(1, -5))
    return prefix?.endsWith('/') ? `${prefix}*` : undefined
  }
  return regexLiteral(pattern.slice(1, -1))
}

/** `\.css$`, `\.(css|less)$`, `\.(?:png|svg)$` and the like: unanchored at the start, so they match by extension only. */
const ASSET = /^\\\.(?:\((?:\?:)?[\w|]+\)|\w+)\$$/

/** Jest and Vitest environment names. null: Node, Intended's default. */
const ENVIRONMENTS: Record<string, 'jsdom' | 'happy-dom' | null> = {
  node: null, 'jest-environment-node': null,
  jsdom: 'jsdom', 'jest-environment-jsdom': 'jsdom',
  'happy-dom': 'happy-dom', '@happy-dom/jest-environment': 'happy-dom',
}

const covers = (first: string, key: string) => first === key || first.endsWith('*') && key.startsWith(first.slice(0, -1))

/** Exact and prefix aliases overlap only when their fixed portions agree. */
function disagree(a: string, at: string, b: string, bt: string): boolean {
  const ap = a.endsWith('*'), bp = b.endsWith('*')
  const ah = ap ? a.slice(0, -1) : a, bh = bp ? b.slice(0, -1) : b
  let sample: string
  if (ap && bp) {
    if (!ah.startsWith(bh) && !bh.startsWith(ah)) return false
    sample = ah.length >= bh.length ? ah : bh
  } else if (ap ? bh.startsWith(ah) : bp ? ah.startsWith(bh) : ah === bh) sample = ap ? bh : ah
  else return false
  const target = (template: string, head: string, star: boolean, value: string) => template.replace('*', star ? value.slice(head.length) : '')
  const differs = (value: string) => target(at, ah, ap, value) !== target(bt, bh, bp, value)
  return differs(sample) || ap && bp && differs(sample + 'alias-probe')
}

/** Read configuration syntax without importing plugins or running project setup. */
export function aliasesFromFrameworkConfigs(dir: string, defaults: Record<string, string> = {}): Migration {
  const result: Migration = { alias: Object.create(null), sources: [], notes: [], conflicts: new Set() }
  const previous: Array<{ key: string; target: string; file: string }> = []
  const conflicts = result.conflicts
  const extensions = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs']
  const files = (name: string, extra: string[] = []) => [...extensions, ...extra].map(ext => join(dir, `${name}.config.${ext}`)).filter(existsSync)
  const choose = (candidates: string[]) => {
    if (candidates.length > 1) {
      result.notes.push(`${candidates.map(file => basename(file)).join(', ')}: multiple configuration files; copy aliases manually`)
      return undefined
    }
    return candidates[0]
  }
  const vitestFiles = files('vitest')
  const vite = choose(vitestFiles.length ? vitestFiles : files('vite'))
  const jestFiles = files('jest', ['json'])
  const jest = jestFiles.length ? choose(jestFiles) : existsSync(join(dir, 'package.json')) ? join(dir, 'package.json') : undefined
  for (const file of [vite, jest].filter((file): file is string => !!file)) {
    const kind = file === vite ? 'resolve.alias' : 'moduleNameMapper'
    let sf: ts.SourceFile
    try {
      const source = readFileSync(file, 'utf8')
      if (file.endsWith('.json')) {
        JSON.parse(source)
        sf = ts.parseJsonText(file, source)
      } else {
        const diagnostics = ts.transpileModule(source, { fileName: file, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).diagnostics ?? []
        if (diagnostics.some(d => d.category === ts.DiagnosticCategory.Error)) throw new Error('configuration has syntax errors')
        sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
      }
    } catch (error) {
      result.notes.push(`${basename(file)}: cannot read ${kind}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    const note = (node: ts.Node | undefined, message: string, field: string = kind) => {
      const line = node ? sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 : 1
      result.notes.push(`${basename(file)}:${line}: ${field}: ${message}`)
    }
    const moduleExports = (node: ts.Node) => ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'module' && node.name.text === 'exports'
    let mutated = false
    const mutations = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && !moduleExports(node.left)) mutated = true
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) mutated = true
      if (ts.isCallExpression(node) && /^(Object\.(assign|defineProperty|defineProperties|setPrototypeOf)|Reflect\.(set|deleteProperty|defineProperty))$/.test(node.expression.getText(sf))) mutated = true
      if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) mutated = true
      ts.forEachChild(node, mutations)
    }
    mutations(sf)
    if (mutated) { note(undefined, 'configuration contains mutations or setup calls; copy aliases manually'); continue }
    const bindings = new Set<string>()
    const bind = (name: ts.BindingName): void => {
      if (ts.isIdentifier(name)) bindings.add(name.text)
      else for (const el of name.elements) if (ts.isBindingElement(el)) bind(el.name)
    }
    for (const statement of sf.statements) {
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) bind(statement.name)
      if (ts.isVariableStatement(statement)) for (const decl of statement.declarationList.declarations) bind(decl.name)
      if (ts.isImportDeclaration(statement) && statement.importClause) {
        if (statement.importClause.name) bind(statement.importClause.name)
        const names = statement.importClause.namedBindings
        if (names && ts.isNamespaceImport(names)) bind(names.name)
        if (names && ts.isNamedImports(names)) for (const name of names.elements) bind(name.name)
      }
    }
    const constants = new Map<string, ts.Expression>()
    const helpers = new Map<string, string>()
    const addImport = (module: string, name: ts.BindingName | ts.ImportClause) => {
      const path = module === 'node:path' || module === 'path'
      const url = module === 'node:url' || module === 'url'
      const framework = ['vite', 'vitest/config', 'jest'].includes(module)
      const named = (local: string, imported: string) => {
        if (path && ['resolve', 'join'].includes(imported) || url && ['fileURLToPath', 'URL'].includes(imported) || framework && imported === 'defineConfig') helpers.set(local, imported)
      }
      const namespace = (local: string) => {
        if (path) for (const member of ['resolve', 'join']) helpers.set(`${local}.${member}`, member)
        if (url) helpers.set(`${local}.fileURLToPath`, 'fileURLToPath')
      }
      if (ts.isImportClause(name)) {
        if (name.name) namespace(name.name.text)
        const bindings = name.namedBindings
        if (bindings && ts.isNamespaceImport(bindings)) namespace(bindings.name.text)
        if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) named(el.name.text, (el.propertyName ?? el.name).text)
      } else if (ts.isIdentifier(name)) namespace(name.text)
      else if (ts.isObjectBindingPattern(name)) for (const el of name.elements) {
        if (ts.isIdentifier(el.name)) named(el.name.text, el.propertyName?.getText(sf) ?? el.name.text)
      }
    }
    let exported: ts.Expression | undefined
    for (const statement of sf.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.importClause) addImport(statement.moduleSpecifier.text, statement.importClause)
      if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) for (const decl of statement.declarationList.declarations) {
        if (!decl.initializer) continue
        if (ts.isIdentifier(decl.name)) constants.set(decl.name.text, decl.initializer)
        const init = decl.initializer
        if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'require' && !bindings.has('require') && init.arguments[0] && ts.isStringLiteralLike(init.arguments[0])) addImport(init.arguments[0].text, decl.name)
      }
      if (ts.isExportAssignment(statement)) exported = statement.expression
      if (ts.isExpressionStatement(statement)) {
        const expression = statement.expression
        if (file.endsWith('.json')) exported = expression
        else if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && moduleExports(expression.left) && !bindings.has('module')) exported = expression.right
      }
    }
    const value = (node: ts.Expression | undefined, seen = new Set<string>()): ts.Expression | undefined => {
      if (!node) return undefined
      while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression
      if (ts.isIdentifier(node) && constants.has(node.text)) {
        if (seen.has(node.text)) return undefined
        return value(constants.get(node.text), new Set([...seen, node.text]))
      }
      if (ts.isCallExpression(node) && helpers.get(node.expression.getText(sf)) === 'defineConfig' && node.arguments.length === 1) return value(node.arguments[0], seen)
      return node
    }
    let uncertain = false
    const entries = (expression: ts.Expression | undefined): Array<[string, ts.Expression]> | undefined => {
      const node = value(expression)
      if (!node || !ts.isObjectLiteralExpression(node)) return undefined
      const fields = new Map<string, ts.Expression>()
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name)) {
          const name = ts.isStringLiteralLike(property.name) ? property.name.text : property.name.getText(sf)
          if (name !== '__proto__' || file.endsWith('.json')) fields.set(name, property.initializer)
        }
        else if (ts.isShorthandPropertyAssignment(property)) fields.set(property.name.text, property.name)
        else { uncertain = true; return undefined }
      }
      return Object.entries(Object.fromEntries(fields))
    }
    const field = (expression: ts.Expression | undefined, key: string) => entries(expression)?.find(([name]) => name === key)?.[1]
    const string = (expression: ts.Expression | undefined, seen = new Set<ts.Expression>()): string | undefined => {
      const node = value(expression)
      if (!node || seen.has(node)) return undefined
      seen = new Set([...seen, node])
      if (ts.isStringLiteralLike(node)) return node.text
      if (ts.isIdentifier(node) && node.text === '__dirname' && !bindings.has('__dirname')) return dirname(file)
      if (!ts.isCallExpression(node)) return undefined
      const helper = helpers.get(node.expression.getText(sf))
      if (helper === 'resolve' || helper === 'join') {
        const args = node.arguments.map(arg => string(arg, seen))
        if (args.some(arg => arg === undefined)) return undefined
        return helper === 'resolve' ? resolve(dir, ...args as string[]) : join(...args as string[])
      }
      if (helper === 'fileURLToPath' && node.arguments.length === 1) {
        const arg = value(node.arguments[0])
        try {
          if (arg && ts.isNewExpression(arg) && ts.isIdentifier(arg.expression) && arg.expression.text === 'URL' && (!bindings.has('URL') || helpers.get('URL') === 'URL') && arg.arguments?.length === 2) {
            const path = string(arg.arguments[0], seen)
            const base = arg.arguments[1]!
            if (path !== undefined && ts.isPropertyAccessExpression(base) && base.name.text === 'url' && ts.isMetaProperty(base.expression) && base.expression.keywordToken === ts.SyntaxKind.ImportKeyword) return fileURLToPath(new URL(path, pathToFileURL(file)))
          }
          const path = string(arg, seen)
          return path?.startsWith('file:') ? fileURLToPath(path) : undefined
        } catch { return undefined }
      }
      return undefined
    }
    const root = basename(file) === 'package.json' ? field(exported, 'jest') : exported
    if (!root && basename(file) === 'package.json') continue
    if (!entries(root)) { note(root, 'dynamic configuration or spread fields; copy aliases manually'); continue }
    const environmentNode = file === vite ? field(field(root, 'test'), 'environment') : field(root, 'testEnvironment')
    const setting = file === vite ? 'test.environment' : 'testEnvironment'
    if (environmentNode) {
      const name = string(environmentNode)
      const environment = name === undefined ? undefined : ENVIRONMENTS[name]
      if (environment === undefined) note(environmentNode, `test environment ${name === undefined ? 'is computed' : JSON.stringify(name)}: Intended has node, jsdom and happy-dom; set environment in intended.config.ts by hand`, setting)
      else if (environment && result.environment && environment !== result.environment) note(environmentNode, `test environment ${JSON.stringify(name)} differs from the other configuration's; set environment in intended.config.ts by hand`, setting)
      else if (environment) result.environment = environment
    }
    const resolveConfig = file === vite ? field(root, 'resolve') : undefined
    const aliases = file === vite ? field(resolveConfig, 'alias') : field(root, 'moduleNameMapper')
    if (!aliases) {
      if (uncertain || resolveConfig && !entries(resolveConfig)) note(root, 'dynamic configuration or spread fields; copy aliases manually')
      continue
    }
    if (file !== vite && field(root, 'projects')) { note(root, 'Jest projects need separate alias configurations; copy mappings manually'); continue }
    const rootSetting = file === vite ? undefined : field(root, 'rootDir')
    const rootDir = rootSetting ? string(rootSetting) : dirname(file)
    if (rootDir === undefined) { note(rootSetting, 'dynamic rootDir; copy mappings manually'); continue }
    const base = resolve(dirname(file), rootDir)
    const rules: Array<{ key?: string; target?: ts.Expression; node: ts.Node; literal?: boolean; pattern?: string }> = []
    const array = value(aliases)
    if (file === vite && array && ts.isArrayLiteralExpression(array)) {
      for (const entry of array.elements) {
        const find = value(field(entry, 'find'))
        if (field(entry, 'customResolver')) { rules.push({ node: entry }); continue }
        if (find && ts.isStringLiteralLike(find)) rules.push({ key: find.text, target: field(entry, 'replacement'), node: entry, literal: true })
        else if (find && ts.isRegularExpressionLiteral(find)) {
          const end = find.text.lastIndexOf('/')
          rules.push({ key: end === find.text.length - 1 ? regexKey(find.text.slice(1, end)) : undefined, target: field(entry, 'replacement'), node: entry })
        } else rules.push({ node: entry })
      }
    } else {
      const fields = entries(aliases)
      if (!fields) { note(aliases, 'dynamic alias table or spread fields; copy aliases manually'); continue }
      for (const [key, target] of fields) rules.push({ key: file === vite ? key : regexKey(key), target, node: target, literal: file === vite, ...(file === vite ? {} : { pattern: key }) })
    }
    const local: Record<string, string> = Object.create(null)
    const earlier: string[] = []
    let blocked = false
    for (const rule of rules) {
      // A mapper that only matches file extensions (`\\.(css|svg)$`) maps assets Intended cannot load under any alias,
      // so skipping it cannot change how a loadable import resolves: later rules still apply.
      if (!blocked && rule.key === undefined && rule.pattern !== undefined && ASSET.test(rule.pattern)) {
        note(rule.node, 'asset mapping: Intended does not load CSS or other assets; mock them with mockImport or keep them out of code under test')
        continue
      }
      if (blocked || rule.key === undefined || !rule.key || rule.literal && rule.key.includes('*')) {
        note(rule.node, 'unsupported ordered rule; copy this and following aliases manually')
        blocked = true
        continue
      }
      const keys = rule.literal ? [rule.key, `${rule.key}/*`] : [rule.key]
      const active = keys.filter(key => !earlier.some(first => covers(first, key)))
      earlier.push(...keys)
      if (!active.length) continue
      let target = string(rule.target)
      const capture = !rule.literal && rule.key.endsWith('*')
      if (target === undefined || target.includes('*') || !rule.literal && ((target.match(/\$1/g)?.length ?? 0) > 1 || target.replace('$1', '').includes('$') || !capture && target.includes('$'))) {
        note(rule.node, 'dynamic replacement, fallback list or unsupported capture; copy this mapping manually')
        continue
      }
      if (file !== vite) target = target.replaceAll('<rootDir>', base)
      if (!isAbsolute(target) && (file === vite || !target.startsWith('.'))) {
        note(rule.node, 'replacement must name a filesystem path; copy package or relative Vite replacements manually')
        continue
      }
      const path = resolve(base, capture ? target.replace('$1', '*') : target)
      const rel = relative(dir, path)
      const normalized = rel.split(sep).join('/')
      const replacement = isAbsolute(rel) || normalized.startsWith('.') ? normalized : `./${normalized}`
      for (const key of active) local[key] = rule.literal && key.endsWith('*') ? `${replacement.replace(/\/$/, '')}/*` : replacement
    }
    for (const [key, target] of Object.entries(local)) {
      for (const old of previous) {
        if (old.file === file || !disagree(old.key, old.target, key, target)) continue
        result.notes.push(`${basename(file)}: alias conflict for '${key}' with ${basename(old.file)} '${old.key}'; copy these aliases manually`)
        delete result.alias[old.key]
        conflicts.add(old.key)
        conflicts.add(key)
      }
      previous.push({ key, target, file })
      if (!conflicts.has(key)) result.alias[key] = target
    }

  }
  result.sources = [...new Set(previous.filter(rule => !conflicts.has(rule.key)).map(rule => `${basename(rule.file)} ${rule.file === vite ? 'resolve.alias' : 'moduleNameMapper'}`))]
  const explicit = Object.keys(result.alias)
  const combined = Object.assign(Object.create(null), defaults) as Record<string, string>
  for (const key of Object.keys(defaults)) {
    if (explicit.some(rule => covers(rule, key)) || [...conflicts].some(rule => covers(rule, key) || covers(key, rule))) delete combined[key]
  }
  result.alias = Object.assign(combined, result.alias)
  return result
}
