// Selected upstream suites, with every manual migration recorded below. No assertions are removed.
import assert from 'node:assert/strict'
import ts from 'typescript'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const cache = join(repo, 'bench/.cache')
const deps = join(repo, 'bench/migration-deps/node_modules')
const cli = join(repo, 'packages/intended/src/cli.ts')
const codemod = join(repo, 'packages/codemod/src/cli.ts')
const run = (cwd: string, executable: string, args: string[]) => execFileSync(executable, args, { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', CI: '1' }, maxBuffer: 10_000_000 })
const node = (cwd: string, args: string[]) => run(cwd, process.execPath, args)
const write = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text)
const edit = (dir: string, file: string, from: string | RegExp, to: string) => {
  const path = join(dir, file)
  const source = readFileSync(path, 'utf8')
  const result = source.replace(from, to)
  assert.notEqual(result, source, `migration no longer applies: ${file}: ${from}`)
  writeFileSync(path, result)
}
const link = (dir: string, name: string, target: string) => {
  const path = join(dir, 'node_modules', name)
  if (!existsSync(path)) symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')
}
function checkout(name: string, url: string, commit: string) {
  const dir = join(cache, name)
  mkdirSync(cache, { recursive: true })
  if (!existsSync(join(dir, '.git'))) {
    run(cache, 'git', ['clone', '--quiet', '--filter=blob:none', url, dir])
    run(dir, 'git', ['checkout', '--quiet', commit])
  }
  assert.equal(run(dir, 'git', ['rev-parse', 'HEAD']).trim(), commit, `stale cache: ${dir}`)
  run(dir, 'git', ['diff', '--exit-code', 'HEAD'])
  const original = join(cache, `${name}-migration-original`)
  rmSync(original, { recursive: true, force: true })
  cpSync(dir, original, { recursive: true, filter: p => !/[/\\](node_modules|\.git)$/.test(p) })
  mkdirSync(join(original, 'node_modules'), { recursive: true })
  for (const entry of readdirSync(deps)) if (!entry.startsWith('.')) link(original, entry, join(deps, entry))
  return original
}
function convert(original: string, file: string) {
  const dir = original.replace(/-original$/, '-intended')
  rmSync(dir, { recursive: true, force: true })
  cpSync(original, dir, { recursive: true, filter: p => !/[/\\]node_modules$/.test(p) })
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  link(dir, 'intended', join(repo, 'packages/intended'))
  for (const entry of readdirSync(deps)) if (!entry.startsWith('.')) link(dir, entry, join(deps, entry))
  console.log(node(dir, [codemod, file]))
  return dir
}
function verify(dir: string, file: string, count: number, pool: string) {
  const output = node(dir, [cli, file, '--pool', pool, '--reporter', 'ndjson'])
  const events = output.trim().split('\n').map(line => JSON.parse(line))
  const end = events.find(event => event.type === 'run:end')
  assert.equal(end?.passed, count, `${dir}: original and converted counts differ`)
  assert.equal(end.failed, 0)
  assert.equal(end.skipped, 0)
  assert.equal(end.todo, 0)
  assert.equal(end.total, count)
  console.log(`${dir.split('/').at(-1)}: ${count} passed (${pool})`)
}

run(join(repo, 'bench/migration-deps'), 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'])
const cosmiconfig = checkout('cosmiconfig', 'https://github.com/cosmiconfig/cosmiconfig.git', '0448bbc92817851bd99b05a7b6b25115bd3a15e6')
// Use the upstream test configuration, including mockReset and restoreMocks.
const vitestOutput = node(cosmiconfig, [join(deps, 'vitest/vitest.mjs'), 'run', 'test/index.test.ts', '--reporter=json'])
const vitest = JSON.parse(vitestOutput.slice(vitestOutput.indexOf('{')))
assert.equal(vitest.numFailedTests, 0)
assert.equal(vitest.numPassedTests, 14)
assert.equal(vitest.numTotalTests, vitest.numPassedTests)
console.log(`cosmiconfig original: ${vitest.numPassedTests} passed`)
// Mark source-only type imports before the module-mock pass moves runtime imports.
edit(cosmiconfig, 'test/index.test.ts', /  (Loader|Loaders|LoaderSync|OptionsSync),/g, '  type $1,')
edit(cosmiconfig, 'test/index.test.ts', 'import { InternalOptions,', 'import type { InternalOptions,')
// Put the top-level dynamic root import into the codemod's supported static import group.
edit(cosmiconfig, 'test/index.test.ts', "const { cosmiconfig, cosmiconfigSync } = await import('../src/index.js');", "import { cosmiconfig, cosmiconfigSync } from '../src/index.js';")
const cosmic = convert(cosmiconfig, 'test/index.test.ts')
// Helpers have no tests, so migrate their Vitest dependency explicitly.
edit(cosmic, 'test/util.ts', "import { Mock, SpyInstance, vi } from 'vitest';", "import type { Mock, SpyInstance } from 'vitest';")
edit(cosmic, 'test/util.ts', "await vi.importActual<typeof import('fs')>('fs')", "await import('node:fs')")
// node:test records each invocation as an object with an arguments field.
for (const file of ['test/index.intent.ts', 'test/util.ts']) edit(cosmic, file, /\b(mock|spy)\.mock\.calls\b/g, '$1.mock.calls.map(call => call.arguments)')
// The original project compiles CommonJS; source execution needs an explicit require.
const loaders = readFileSync(join(cosmic, 'src/loaders.ts'), 'utf8')
write(cosmic, 'src/loaders.ts', "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\n" + loaders)
// Resolve the codemod's explicit unknown-origin TODOs now that both factories are Node spies.
edit(cosmic, 'test/index.intent.ts', /\(\/\* TODO\(intended\): unknown spy origin;[^\n]*\n([^]*?)\n\*\/ undefined\)/g, '($1)')
// Replace the bundler-provided CommonJS directory global in this ESM test.
edit(cosmic, 'test/index.intent.ts', "import path from 'path';", "import path from 'path';\nimport { fileURLToPath } from 'node:url';\nconst __dirname = path.dirname(fileURLToPath(import.meta.url));")
// Translate upstream mockReset for the two constructor spies (their implementations are empty).
edit(cosmic, 'test/index.intent.ts', 'temp.clean();', 'temp.clean(); createExplorerMock.mock.resetCalls(); createExplorerSyncMock.mock.resetCalls();')
// Upstream uses TypeScript's import elision rather than `import type` throughout its source.
const sources = readdirSync(join(cosmic, 'src')).filter(entry => entry.endsWith('.ts')).map(entry => join(cosmic, 'src', entry))
const program = ts.createProgram(sources, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, esModuleInterop: true, noEmitOnError: false })
const emitted = new Map<string, string>()
program.emit(undefined, (file, text) => { if (file.endsWith('.js')) emitted.set(file.replace(/\.js$/, '.ts'), text) })
assert(emitted.size >= sources.length)
for (const [file, text] of emitted) {
  assert(file.startsWith(join(cosmic, 'src') + '/'), `unexpected emitted path: ${file}`)
  writeFileSync(file, text)
}
write(cosmic, 'intended.config.mts', 'export default { resolveExtensions: true, transformTypes: true }\n')
verify(cosmic, 'test/index.intent.ts', vitest.numPassedTests, 'processes')

const file = 'src/main/ipc/utils/__tests__/handlerFactory.test.ts'
const autosteer = checkout('autosteer', 'https://github.com/notch-ai/autosteer.git', '7876658fa8a8ed32e2c2669cb65fb4cbc11c50f1')
const require = createRequire(import.meta.url)
const { moduleNameMapper } = require(join(autosteer, 'jest.config.js'))
// Node-only utility slice: retain the upstream mapper, without the application's browser setup.
write(autosteer, 'migration.jest.json', JSON.stringify({ testEnvironment: 'node', moduleNameMapper, transform: { '^.+\\.tsx?$': [join(deps, 'ts-jest'), { isolatedModules: true, diagnostics: false }] } }))
node(autosteer, [join(deps, 'jest/bin/jest.js'), '--config', 'migration.jest.json', '--runInBand', '--runTestsByPath', file, '--json', '--outputFile', 'migration-result.json'])
const jest = JSON.parse(readFileSync(join(autosteer, 'migration-result.json'), 'utf8'))
assert.equal(jest.numFailedTests, 0)
assert.equal(jest.numPassedTests, 30)
assert.equal(jest.numTotalTests, jest.numPassedTests)
console.log(`autosteer original: ${jest.numPassedTests} passed`)
const auto = convert(autosteer, file)
// Keep the alias generated by the codemod from the original moduleNameMapper.
// Autosteer is CommonJS, so the codemod writes .mts.
const config = readFileSync(join(auto, 'intended.config.mts'), 'utf8')
assert(config.includes('@/*'), 'moduleNameMapper alias was not migrated')
assert(config.includes('transformTypes: true'), 'TypeScript transform was not enabled')
for (const pool of ['threads', 'processes']) verify(auto, file.replace('.test.ts', '.intent.ts'), jest.numPassedTests, pool)
