import ts from 'typescript'
import { anchorOf, type Anchored } from './index.ts'

type Edit = { start: number; end: number; text: string }
type Fn = ts.ArrowFunction | ts.FunctionExpression

/** Mock APIs are deliberately conservative: an unsupported expression becomes an inert TODO. */
export function convertMocks(sf: ts.SourceFile) {
  const edits: Edit[] = []
  const notes: Anchored[] = []
  const tools = new Map<Fn, string>()
  const scopes = new Map<Fn, boolean>()
  const options = { noResolve: true, noLib: true, allowJs: true }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = (name) => name === sf.fileName ? sf : undefined
  const checker = ts.createProgram([sf.fileName], options, host).getTypeChecker()
  const symbol = (n: ts.Node) => ts.isShorthandPropertyAssignment(n.parent) ? checker.getShorthandAssignmentValueSymbol(n.parent) : ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? checker.getSymbolAtLocation(n) : undefined
  const namespaces = new Map<ts.Symbol, string>()
  const names = new Set<string>()
  const trackers = new Map<ts.Node, Fn | undefined>()
  // In a node:test file, `x.mock` on anything but a converted spy is Node's own mock API (t.mock, fn.mock.calls).
  const nodeTest = sf.statements.some((s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === 'node:test')
  const walk = (n: ts.Node, visit: (n: ts.Node) => void) => {
    visit(n)
    ts.forEachChild(n, (child) => walk(child, visit))
  }
  walk(sf, (n) => {
    if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) names.add(n.text)
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && ['vitest', '@jest/globals'].includes(n.moduleSpecifier.text)) {
      const bindings = n.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) {
        if (['vi', 'jest'].includes((binding.propertyName ?? binding.name).text) && symbol(binding.name)) namespaces.set(symbol(binding.name)!, (binding.propertyName ?? binding.name).text)
      }
    }
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && ts.isCallExpression(n.initializer) && n.initializer.expression.getText(sf) === 'require' && ['vitest', '@jest/globals'].includes(n.initializer.arguments[0]?.getText(sf).slice(1, -1) ?? '')) {
      for (const binding of n.name.elements) if (['vi', 'jest'].includes((binding.propertyName ?? binding.name).getText(sf)) && symbol(binding.name)) namespaces.set(symbol(binding.name)!, (binding.propertyName ?? binding.name).getText(sf))
    }
    if (!(ts.isArrowFunction(n) || ts.isFunctionExpression(n)) || !ts.isCallExpression(n.parent)) return
    const call = n.parent
    if (call.arguments[1] === n) {
      const text = call.expression.getText(sf)
      if (/^(it|test|specify|xit|xtest|xspecify)(\.(only|skip|concurrent))?(\.each(?:.|\n)*)?$/.test(text)) scopes.set(n, false)
    }
    if (call.arguments.at(-1) === n && /^(beforeEach|afterEach|setup|teardown)$/.test(call.expression.getText(sf))) scopes.set(n, true)
  })
  const fresh = (base: string) => {
    let name = base
    for (let i = 1; names.has(name); i++) name = `${base}${i}`
    names.add(name)
    return name
  }
  const globalName = fresh('mock')
  const toolName = fresh('t')
  // The unused context parameter before `t`: never shadow a file's own `_` (lodash-style imports).
  const contextName = fresh('_')
  const scopeOf = (n: ts.Node) => {
    for (let p: ts.Node | undefined = n; p; p = p.parent) if (scopes.has(p as Fn)) return p as Fn
    return undefined
  }
  const tracker = (n: ts.Node) => {
    const scope = scopeOf(n)
    trackers.set(n, scope)
    if (!scope) return globalName
    let name = tools.get(scope)
    if (!name) tools.set(scope, name = toolName)
    return `${name}.mock`
  }
  const clock = (n: ts.Node) => `${tracker(n).slice(0, -5)}.clock`
  const frameworkKind = (n: ts.Node) => ts.isIdentifier(n) ? symbol(n) ? namespaces.get(symbol(n)!) : ['vi', 'jest'].includes(n.text) ? n.text : undefined : undefined
  const framework = (n: ts.Node) => frameworkKind(n) !== undefined
  const member = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n)) return { owner: n.expression, name: n.name.text }
    if (ts.isElementAccessExpression(n)) return { owner: n.expression, name: ts.isStringLiteralLike(n.argumentExpression) ? n.argumentExpression.text : '' }
    return undefined
  }
  const api = (n: ts.Node) => {
    const m = member(n)
    return m && framework(m.owner) ? m.name : undefined
  }
  const add = (n: ts.Node, text: string) => edits.push({ start: n.getStart(sf), end: n.getEnd(), text })
  const todo = (n: ts.Node, reason: string) => {
    notes.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, message: `${ts.isCallExpression(n) ? n.expression.getText(sf) : n.getText(sf)}: ${reason}` , anchor: anchorOf(n, sf) })
    const original = n.getText(sf).replaceAll('*/', '* /')
    trackers.delete(n)
    replace(n, `${ts.isExpressionStatement(n.parent) ? 'void ' : ''}(/* TODO(intended): ${reason}\n${original}\n*/ undefined)`)
  }
  const spies = new Set<ts.Symbol>()
  const shared = new Set<ts.Symbol>()
  let unnamedShared = false
  const origins = new Map<ts.Symbol, ts.Symbol>()
  const functions = new Set<ts.Symbol>()
  const autoFactories = new Set<ts.Symbol>()
  const autoRoots = new Set<ts.Symbol>()
  walk(sf, n => {
    if (!ts.isImportDeclaration(n) || !ts.isStringLiteral(n.moduleSpecifier) || n.moduleSpecifier.text !== 'intended') return
    const bindings = n.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) {
      const s = symbol(binding.name)
      if ((binding.propertyName ?? binding.name).text === 'automock' && s) autoFactories.add(s)
    }
  })
  const autoOrigin = (n: ts.Expression): ts.Symbol | undefined => {
    while (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) n = n.expression
    const s = ts.isIdentifier(n) ? symbol(n) : undefined
    return s && autoRoots.has(s) ? s : undefined
  }
  // Every function reached through an automocked module is a Node spy, including default objects and aliases.
  for (let size = -1; size !== autoRoots.size;) {
    size = autoRoots.size
    walk(sf, n => {
      if (!ts.isVariableDeclaration(n) || !n.initializer) return
      if (!(ts.isCallExpression(n.initializer) && autoFactories.has(symbol(n.initializer.expression)!)) && !autoOrigin(n.initializer)) return
      const origin = autoOrigin(n.initializer)
      const bindings = ts.isObjectBindingPattern(n.name) ? n.name.elements.map(e => e.name) : [n.name]
      for (const binding of bindings) {
        const s = ts.isIdentifier(binding) ? symbol(binding) : undefined
        if (!s) continue
        autoRoots.add(s)
        spies.add(s)
        functions.add(s)
        origins.set(s, origin ? origins.get(origin) ?? origin : s)
      }
      // A module may contain spies the test never names, so clearAllMocks still needs explicit resets.
      unnamedShared = true
    })
  }
  const spySymbol = (n: ts.Expression) => autoOrigin(n) ?? symbol(ts.isPropertyAccessExpression(n) ? n.name : n)
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || !['fn', 'spyOn'].includes(api(n.expression) ?? '')) return
    let outer: ts.Node = n
    while (ts.isPropertyAccessExpression(outer.parent) && ts.isCallExpression(outer.parent.parent)) outer = outer.parent.parent
    const parent = outer.parent
    const target = ts.isVariableDeclaration(parent) ? parent.name : ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken ? parent.left : undefined
    // Spies made in a test or hook are per-intent t.mock spies, fresh each time; others are shared across intents.
    if (!scopeOf(n)) {
      const s = target && ts.isIdentifier(target) ? symbol(target) : undefined
      if (s) shared.add(s)
      else unnamedShared = true
    }
    if (target) {
      const s = symbol(ts.isPropertyAccessExpression(target) ? target.name : target)
      if (s) {
        spies.add(s)
        origins.set(s, s)
        if (api(n.expression) === 'fn') functions.add(s)
      }
    }
  })
  // A spy in an object that is destructured, as module mocks are: `const dbMock = { save: vi.fn() }` then
  // `const { save } = dbMock`.
  const objectSpies = new Map<ts.Symbol, Set<string>>()
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || api(n.expression) !== 'fn') return
    let outer: ts.Node = n
    while (ts.isPropertyAccessExpression(outer.parent) && ts.isCallExpression(outer.parent.parent)) outer = outer.parent.parent
    const property = outer.parent
    if (!ts.isPropertyAssignment(property) || !ts.isObjectLiteralExpression(property.parent)) return
    let holder: ts.Node = property.parent
    while (!ts.isVariableDeclaration(holder) && !ts.isSourceFile(holder) && !ts.isBlock(holder.parent ?? holder)) holder = holder.parent
    const s = ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name) ? symbol(holder.name) : undefined
    if (s) objectSpies.set(s, (objectSpies.get(s) ?? new Set()).add(property.name.getText(sf)))
  })
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !ts.isObjectBindingPattern(n.name) || !n.initializer || !ts.isIdentifier(n.initializer)) return
    const names = objectSpies.get(symbol(n.initializer)!)
    for (const el of n.name.elements) {
      const prop = (el.propertyName ?? el.name).getText(sf)
      const s = ts.isIdentifier(el.name) ? symbol(el.name) : undefined
      if (names?.has(prop) && s) {
        spies.add(s)
        origins.set(s, s)
        functions.add(s)
      }
    }
  })
  // Follow simple aliases, including aliases declared before an assignment in a hook.
  for (let size = -1; size !== spies.size;) {
    size = spies.size
    walk(sf, (n) => {
      if (ts.isVariableDeclaration(n) && n.initializer && spies.has(spySymbol(n.initializer)!)) {
        const s = symbol(n.name)
        if (s) {
          spies.add(s)
          origins.set(s, origins.get(spySymbol(n.initializer)!)!)
        }
      }
    })
  }
  let changedFunction = false
  walk(sf, (n) => {
    if (!ts.isCallExpression(n)) return
    const m = member(n.expression)
    if (m && /^mock(Implementation|Return|Resolved|Rejected|Reset)/.test(m.name) && functions.has(origins.get(spySymbol(m.owner)!)!)) changedFunction = true
  })
  /** Every shared spy has a name in scope here, so none would silently keep its calls. */
  const clearable = (n: ts.Node) => {
    if (unnamedShared) return false
    const visible = new Set(checker.getSymbolsInScope(n, ts.SymbolFlags.Variable))
    return [...shared].every((s) => visible.has(s))
  }
  const render = (n: ts.Node) => {
    let text = n.getText(sf)
    for (const e of edits.filter((e) => e.start >= n.getStart(sf) && e.end <= n.getEnd()).sort((a, b) => b.start - a.start))
      text = text.slice(0, e.start - n.getStart(sf)) + e.text + text.slice(e.end - n.getStart(sf))
    return text
  }
  const spyOnCall = (n: ts.Node) => ts.isCallExpression(n) && api(n.expression) === 'spyOn' && n.arguments.length === 2 && !n.typeArguments?.length && !n.arguments.some(ts.isSpreadElement)
  const replace = (n: ts.Node, text: string) => {
    for (let i = edits.length - 1; i >= 0; i--) if (edits[i]!.start >= n.getStart(sf) && edits[i]!.end <= n.getEnd()) edits.splice(i, 1)
    for (const child of trackers.keys()) if (child !== n && child.getStart(sf) >= n.getStart(sf) && child.getEnd() <= n.getEnd()) trackers.delete(child)
    add(n, text)
  }
  const implementation = (method: string, arg: string) => method.replace(/Once$/, '') === 'mockImplementation' ? arg
    : method.replace(/Once$/, '') === 'mockResolvedValue' ? `async () => (${arg})`
    : method.replace(/Once$/, '') === 'mockRejectedValue' ? `async () => { throw ${arg} }` : `() => (${arg})`
  const hints: Record<string, string> = {
    clearAllMocks: 'a spy shared across tests has no name in scope here; reset each with spy.mock.resetCalls()',
    resetAllMocks: 'reset calls and implementations explicitly with Node mock contexts',
    resetModules: 'load a fresh local generation with mockImport in a reusable given step; packages and built-ins stay cached',
    mock: 'only a top-level mock with a literal path and an optional factory converts (to mockImport, with every other mock in the file); use vi.hoisted for eager shared factory bindings, or convert this one by hand with mockImport',
    doMock: 'put mockImport in a reusable given step for per-intent dependencies; use a serial shared spy when only function behavior changes',
    unmock: 'omit the dependency from the next mockImport generation; existing imports stay mocked',
    hoisted: 'only a top-level inline zero-argument callback converts; initialize shared values inside it instead of eagerly reading ordinary file or imported bindings',
    stubGlobal: 'use t.mock.method for functions and t.cleanup to restore other globals',
    stubEnv: 'set process.env explicitly and restore it with t.cleanup',
    waitFor: 'use an explicit async retry loop with t.signal',
    mockRestore: 'Node restore preserves history and the detached spy implementation; restore and reset explicitly',
    restoreAllMocks: 'Node restoreAll also resets fn implementations; restore method spies explicitly',
  }
  const clockOptions = (n?: ts.Expression): string | undefined => {
    if (!n) return ''
    if (!ts.isObjectLiteralExpression(n)) return undefined
    const props = new Map<string, ts.Expression>()
    for (const p of n.properties) {
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) return undefined
      const key = ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name) ? p.name.text : ''
      if (!['now', 'toFake', 'shouldAdvanceTime', 'advanceTimeDelta'].includes(key) || props.has(key)) return undefined
      props.set(key, ts.isPropertyAssignment(p) ? p.initializer : p.name)
    }
    const options: string[] = []
    if (props.has('now')) options.push(`now: ${render(props.get('now')!)}`)
    if (props.has('toFake')) {
      const fake = props.get('toFake')!
      if (!ts.isArrayLiteralExpression(fake)) return undefined
      const apis = new Set<string>()
      for (const element of fake.elements) {
        if (!ts.isStringLiteralLike(element)) return undefined
        const api = element.text.replace(/^clear/, 'set')
        if (!['setTimeout', 'setInterval', 'setImmediate', 'Date'].includes(api)) return undefined
        apis.add(api)
      }
      if (apis.size) options.push(`apis: [${[...apis].map((api) => `'${api}'`).join(', ')}]`)
    }
    const advance = props.get('shouldAdvanceTime')
    if (advance) {
      const delta = props.get('advanceTimeDelta')
      options.push(`advanceWithRealTime: ${delta ? advance.kind === ts.SyntaxKind.TrueKeyword ? render(delta) : `(${render(advance)}) ? ${render(delta)} : false` : render(advance)}`)
    }
    return options.length ? `{ ${options.join(', ')} }` : ''
  }
  const timerMethods: Record<string, [string, number]> = {
    useRealTimers: ['uninstall', 0],
    advanceTimersByTime: ['tick', 1], advanceTimersByTimeAsync: ['tickAsync', 1],
    advanceTimersToNextTimer: ['next', 0], advanceTimersToNextTimerAsync: ['nextAsync', 0],
    runAllTimers: ['runAll', 0], runAllTimersAsync: ['runAllAsync', 0],
    runOnlyPendingTimers: ['runOnlyPending', 0], runOnlyPendingTimersAsync: ['runOnlyPendingAsync', 0],
    getTimerCount: ['pending', 0], setSystemTime: ['setTime', 1], getMockedSystemTime: ['now', 0], now: ['now', 0],
  }
  let stubNoted = false
  let concurrent = false
  let metaEnv = false
  walk(sf, n => {
    if (ts.isCallExpression(n) && /\b(?:it|test|describe)\.concurrent\b/.test(n.expression.getText(sf))) concurrent = true
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'env' && ts.isMetaProperty(n.expression)
      || ts.isElementAccessExpression(n) && ts.isMetaProperty(n.expression)
      || ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && ts.isMetaProperty(n.initializer)
        && n.name.elements.some(e => (e.propertyName ?? e.name).getText(sf) === 'env')) metaEnv = true
  })
  const timerSetups: ts.CallExpression[] = []
  walk(sf, (n) => { if (ts.isCallExpression(n) && api(n.expression) === 'useFakeTimers') timerSetups.push(n) })
  const repeatedTimers = (n: ts.Node) => {
    const scope = scopeOf(n)
    const hook = scopes.get(scope!)
    const sameTracker = timerSetups.filter((setup) => scopeOf(setup) === scope || hook && scopes.get(scopeOf(setup)!))
    return sameTracker.length > 1 || !hook && timerSetups.some((setup) => scopes.get(scopeOf(setup)!))
  }
  const discarded = (node: ts.Node) => {
    const expression = ts.isAwaitExpression(node.parent) ? node.parent : node
    return ts.isExpressionStatement(expression.parent) || ts.isArrowFunction(expression.parent) && expression.parent.body === expression && scopes.has(expression.parent)
  }
  const resetsName = fresh('mockResets')
  let resets = false
  walk(sf, n => {
    if (!ts.isCallExpression(n)) {
      const metadata = member(n)
      const context = metadata && member(metadata.owner)
      if (metadata && ['results', 'instances', 'contexts'].includes(metadata.name) && context?.name === 'mock' && spies.has(spySymbol(context.owner)!)) resets = true
      return
    }
    const m = member(n.expression)
    if (api(n.expression) === 'clearAllMocks' && unnamedShared || api(n.expression) === 'resetAllMocks' || m && ['mockReset', 'mockRestore', 'mockImplementationOnce', 'mockReturnValueOnce', 'mockResolvedValueOnce', 'mockRejectedValueOnce'].includes(m.name) && spies.has(spySymbol(m.owner)!)) resets = true
  })
  const creation = (n: ts.Node, kind: string, method: 'fn' | 'method', args: string[], override?: string) => {
    const owner = tracker(n)
    if (!resets) return `${owner}.${method}(${args.join(', ')})`
    const dispose = scopeOf(n) ? `(cleanup${/\.[cm]?tsx?$/.test(sf.fileName) ? ': () => void' : ''}) => ${resetsName}.onCleanup(${owner.slice(0, -5)}, cleanup)` : 'undefined'
    return `${resetsName}.${method}(${owner}, '${kind}', ${dispose}${args.length ? `, ${args.join(', ')}` : method === 'fn' && override ? ', undefined' : ''}${override ? `, ${override}` : ''})`
  }
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n) || ts.isImportDeclaration(n)) return
    ts.forEachChild(n, visit)
    if (ts.isCallExpression(n)) {
      if (resets && autoFactories.has(symbol(n.expression)!)) { replace(n, `${resetsName}.adopt(${render(n)}, '${/jest automock/.test(n.arguments[0]?.getFullText(sf) ?? '') ? 'jest' : 'vi'}')`); return }
      const method = api(n.expression)
      const m = member(n.expression)
      const args = n.arguments.map(render)
      if (method !== undefined) {
        if (n.typeArguments?.length || n.arguments.some(ts.isSpreadElement)) { todo(n, 'mock type arguments or spread arguments need a manual Node signature'); return }
        if (method === 'fn' && args.length <= 1) {
          replace(n, creation(n, frameworkKind(m!.owner)!, 'fn', args))
        } else if (!scopeOf(n)) {
          // Module mocks have their own advice: they are not side effects to move, but imports to load with mockImport.
          todo(n, ['mock', 'doMock', 'resetModules', 'hoisted', 'unmock', 'requireActual', 'importActual'].includes(method) ? hints[method] ?? hints.mock!
            : 'move side effects into beforeEach or an intent using t.mock; declaration/worker-scoped mocks can leak across files')
        } else if (resets && ['resetAllMocks', 'clearAllMocks', 'restoreAllMocks'].includes(method) && !args.length && discarded(n)) {
          replace(n, `${resetsName}.all('${frameworkKind(m!.owner)}', '${method === 'resetAllMocks' ? 'reset' : method === 'clearAllMocks' ? 'clear' : 'restoreMethod'}')`)
        } else if (['waitFor', 'waitUntil'].includes(method) && frameworkKind(m!.owner) === 'vi') {
          if (args.length < 1 || args.length > 2 || timerSetups.length) {
            todo(n, 'polling needs a callback and optional timeout/options; fake-timer polling requires an explicit t.clock advance loop')
          } else {
            replace(n, `${tracker(n).slice(0, -5)}.${method}(${args.join(', ')})`)
          }
        } else if (['stubGlobal', 'stubEnv', 'unstubAllGlobals', 'unstubAllEnvs'].includes(method) && frameworkKind(m!.owner) === 'vi') {
          const expression = ts.isAwaitExpression(n.parent) ? n.parent : n
          const standalone = ts.isExpressionStatement(expression.parent) || ts.isArrowFunction(expression.parent) && expression.parent.body === expression && scopes.has(expression.parent)
          if (!standalone || args.length !== (method.startsWith('stub') ? 2 : 0) || concurrent || metaEnv && ['stubEnv', 'unstubAllEnvs'].includes(method)) {
            let expression: ts.Node = n
            while ((ts.isPropertyAccessExpression(expression.parent) || ts.isElementAccessExpression(expression.parent) || ts.isCallExpression(expression.parent)) && expression.parent.expression === expression) expression = expression.parent
            todo(expression, 'stub conversion requires standalone calls in serial tests with the standard arguments; import.meta.env needs a bundler-specific migration')
          } else {
            const call = `${tracker(n).slice(0, -5)}.${method}(`
            replace(n, `${call}${args.join(', ')})`)
            // Vitest keeps a stub for later tests unless unstubEnvs / unstubGlobals is set; an intent's ends with it.
            if (!stubNoted && method.startsWith('stub')) {
              stubNoted = true
              notes.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, info: true, anchor: call, message: `${method}: restored when the intent ends, as with Vitest's unstubEnvs / unstubGlobals; without those settings Vitest kept stubs for later tests` })
            }
          }
        } else if (method === 'spyOn' && args.length === 2) {
          replace(n, creation(n, frameworkKind(m!.owner)!, 'method', args))
        } else if (method === 'useFakeTimers' && repeatedTimers(n)) {
          todo(n, 'Node enable throws when timers are already enabled; combine fake timer setup in one beforeEach')
        } else if (method === 'useFakeTimers' && args.length <= 1 && clockOptions(n.arguments[0]) !== undefined) {
          replace(n, `${clock(n)}.install(${clockOptions(n.arguments[0])})`)
        } else if (timerMethods[method] && args.length === timerMethods[method]![1]) {
          replace(n, `${clock(n)}.${timerMethods[method]![0]}(${args.join(', ')})`)
        } else if ((ts.isExpressionStatement(n.parent) || ts.isAwaitExpression(n.parent) && ts.isExpressionStatement(n.parent.parent)) && method === 'restoreAllMocks' && !args.length && !changedFunction) {
          replace(n, `${tracker(n)}.restoreAll()`)
        } else if ((ts.isExpressionStatement(n.parent) || ts.isAwaitExpression(n.parent) && ts.isExpressionStatement(n.parent.parent)) && method === 'clearAllMocks' && !args.length && clearable(n)) {
          // clearAllMocks keeps implementations and forgets calls: resetCalls on every spy shared across intents.
          const names = [...shared].map((s) => s.name)
          replace(n, names.length ? names.map((name) => `${name}.mock.resetCalls()`).join('; ') : 'void 0 /* clearAllMocks: each intent already gets fresh t.mock spies */')
        } else {
          todo(n, hints[method] ?? (/(Async|PendingTimers)/.test(method) ? 'Node has no equivalent timer/microtask draining API; advance and await explicitly' : 'use the Node mock API explicitly; no equivalent supported conversion'))
        }
        return
      }
      if (!m || !/^mock[A-Z]|^getMock/.test(m.name)) return
      const direct = ts.isCallExpression(m.owner) && api(m.owner.expression) === 'fn' ? m.owner : undefined
      const s = spySymbol(m.owner)
      const standalone = ts.isExpressionStatement(n.parent)
      if (n.arguments.some(ts.isSpreadElement)) { todo(n, 'spread arguments need a manual Node mock signature'); return }
      if (args.length === 1 && ['mockImplementation', 'mockReturnValue', 'mockResolvedValue', 'mockRejectedValue'].includes(m.name) && direct && !direct.arguments.length && !direct.typeArguments?.length) {
        const value = fresh('value')
        const arg = n.arguments[0]!
        const literal = ts.isStringLiteralLike(arg) || ts.isNumericLiteral(arg) || ts.isBigIntLiteral(arg) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(arg.kind)
        const capture = m.name !== 'mockImplementation' && !literal
        const created = resets ? creation(n, frameworkKind(member(direct.expression)!.owner)!, 'fn', [], implementation(m.name, capture ? value : args[0]!)) : `${tracker(n)}.fn(${implementation(m.name, capture ? value : args[0]!)})`
        replace(n, capture ? `((${value}) => ${created})(${args[0]})` : created)
      } else if (s && spies.has(s) && standalone && ['mockImplementation', 'mockReturnValue', 'mockResolvedValue', 'mockRejectedValue', 'mockImplementationOnce', 'mockReturnValueOnce', 'mockResolvedValueOnce', 'mockRejectedValueOnce'].includes(m.name) && args.length === 1) {
        if (!scopeOf(n)) todo(n, 'move implementation changes into an intent or beforeEach so cleanup can isolate them')
        else {
          const value = fresh('value')
          const capture = /mock(Return|Resolved|Rejected)Value/.test(m.name)
          const receiver = fresh('spy')
          const change = `${capture ? receiver : render(m.owner)}.mock.${m.name.endsWith('Once') ? 'mockImplementationOnce' : 'mockImplementation'}(${implementation(m.name, capture ? value : args[0]!)})`
          replace(n, capture ? `void ((${receiver}, ${value}) => ${change})(${render(m.owner)}, ${args[0]})` : change)
        }
      } else if (resets && s && spies.has(s) && discarded(n) && ['mockReset', 'mockRestore'].includes(m.name) && !args.length && scopeOf(n)) {
        replace(n, `${resetsName}.reset(${render(m.owner)}, ${m.name === 'mockRestore'})`)
      } else if (s && spies.has(s) && standalone && m.name === 'mockClear' && !args.length) {
        replace(n, `${render(m.owner)}.mock.resetCalls()`)
      } else if (args.length === 1 && ['mockImplementation', 'mockReturnValue', 'mockResolvedValue', 'mockRejectedValue'].includes(m.name) && spyOnCall(m.owner) && scopeOf(n)) {
        // `spyOn(obj, 'm').mockReturnValue(v)` replaces the method for this intent, as `t.mock.method(obj, 'm', impl)` does.
        const [object, key] = (m.owner as ts.CallExpression).arguments.map(render)
        const value = fresh('value')
        const arg = n.arguments[0]!
        const literal = ts.isStringLiteralLike(arg) || ts.isNumericLiteral(arg) || ts.isBigIntLiteral(arg) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(arg.kind)
        const capture = m.name !== 'mockImplementation' && !literal
        const method = resets ? creation(n, frameworkKind(member((m.owner as ts.CallExpression).expression)!.owner)!, 'method', [object!, key!], implementation(m.name, capture ? value : args[0]!)) : `${tracker(n)}.method(${object}, ${key}, ${implementation(m.name, capture ? value : args[0]!)})`
        // A statement starting with `(` would continue the previous line's expression without a semicolon.
        replace(n, capture ? `${standalone ? 'void ' : ''}((${value}) => ${method})(${args[0]})` : method)
      } else todo(n, hints[m.name] ?? 'spy chaining, return values or this mock method need a manual Node conversion')
      return
    }
    const m = member(n)
    if (m && framework(m.owner) && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) {
      todo(n, 'use the Node mock API explicitly; framework members cannot run outside their runner')
      return
    }
    if (framework(n) && !ts.isImportSpecifier(n.parent) && !ts.isBindingElement(n.parent) && member(n.parent)?.owner !== n && !ts.isQualifiedName(n.parent)) {
      todo(n, 'framework objects cannot run outside their runner; use t.mock explicitly')
      if (ts.isShorthandPropertyAssignment(n.parent)) replace(n.parent, `${n.getText(sf)}: ${render(n)}`)
      return
    }
    if (!m) return
    if (m.name === 'mock' && spies.has(spySymbol(m.owner)!) && member(n.parent)?.owner !== n) {
      todo(n, 'extracted mock contexts need a manual migration; read calls/results/instances/contexts on the spy directly')
      return
    }
    if (/^mock[A-Z]|^getMock/.test(m.name) && spies.has(spySymbol(m.owner)!) && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) {
      todo(n, 'extract the corresponding Node mock context method explicitly')
      return
    }
    const context = member(m.owner)
    if (context?.name !== 'mock') return
    if (!spies.has(spySymbol(context.owner)!)) { if (nodeTest) return; todo(n, 'unknown spy origin; adapt Node call records only after converting its creation'); return }
    if (resets && ['results', 'instances', 'contexts'].includes(m.name)) {
      const parent = n.parent
      if (ts.isBinaryExpression(parent) && parent.left === n && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        || ts.isDeleteExpression(parent) || ts.isPostfixUnaryExpression(parent) || ts.isPrefixUnaryExpression(parent) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(parent.operator)) todo(parent, 'replacing or deleting mock metadata needs a manual migration')
      else replace(n, `${resetsName}.metadata(${render(context.owner)}, '${m.name}')`)
    } else if (m.name === 'calls') {
      if (ts.isPropertyAccessExpression(n.parent) && n.parent.name.text === 'length') return
      replace(n, `${render(context.owner)}.mock.calls.map((c) => c.arguments)`)
    } else if (m.name === 'lastCall') replace(n, `${render(context.owner)}.mock.calls.at(-1)?.arguments`)
    else todo(n, hints[m.name] ?? 'Node has no equivalent mock metadata; inspect spy.mock.calls explicitly')
  }
  visit(sf)
  for (const fn of tools.keys()) if (![...trackers.values()].includes(fn)) tools.delete(fn)
  const global = [...trackers.values()].includes(undefined)
  const reset = resets ? { name: resetsName, create: fresh('createMockRegistry') } : undefined
  return { edits, notes, tools, global, globalName, contextName, toolName, reset }
}
