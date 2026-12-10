import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { aliasesFromFrameworkConfigs } from '../src/config-aliases.ts'
import { transform } from '../src/index.ts'
import { intent, expect } from 'intended'
import { runEvents, tempProject } from '../../intended/test/helpers.ts'

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const convert = (dir: string, args = ['sum.test.ts']) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' })

for (const kind of ['vite', 'vitest', 'jest', 'package'] as const) {
  intent(`the CLI migrates ${kind} aliases without executing config code and converted imports run`, async (_, t) => {
    const dir = tempProject(t)
    mkdirSync(join(dir, 'src', "we'ird"), { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'src', "we'ird", 'sum.ts'), 'export const sum = (a: number, b: number) => a + b\n')
    writeFileSync(join(dir, 'src', 'settings.ts'), 'export const answer = 3\n')
    writeFileSync(join(dir, 'sum.test.ts'), "import { sum } from '@lib/sum'\nimport { answer } from 'settings'\ntest('sum', () => expect(sum(1, 2)).toBe(answer))\n")
    if (kind === 'vite' || kind === 'vitest') {
      writeFileSync(join(dir, `${kind}.config.ts`), `import { defineConfig } from '${kind === 'vitest' ? 'vitest/config' : 'vite'}'
import { fileURLToPath as fromURL } from 'node:url'
import * as path from 'node:path'
throw new Error('configuration must never execute during migration')
const aliases = { '@lib': fromURL(new URL("./src/we'ird", import.meta.url)), settings: path.resolve(__dirname, 'src/settings.ts') }
export default defineConfig({ resolve: { alias: aliases } })
`)
    } else {
      const config = { moduleNameMapper: { '^@lib/(.*)$': "<rootDir>/src/we'ird/$1", '^settings$': '<rootDir>/src/settings.ts' } }
      if (kind === 'package') writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', jest: config }))
      else writeFileSync(join(dir, 'jest.config.cjs'), `throw new Error('configuration must never execute during migration')\nmodule.exports = ${JSON.stringify(config)}\n`)
    }
    const output = convert(dir)
    expect(output).not.toContain('TODO')
    expect(readFileSync(join(dir, 'intended.config.ts'), 'utf8')).toContain('@lib/*')
    for (const pool of ['threads', 'processes']) {
      const run = await runEvents(dir, ['--pool', pool])
      expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(run.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
      expect(run.code).toBe(0)
    }
  })
}

intent('Jest rootDir and mapper paths are relative to the config, including JSON config', async (_, t) => {
  const dir = tempProject(t)
  mkdirSync(join(dir, 'app', 'src'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'app', 'src', 'sum.js'), 'export const value = 3')
  writeFileSync(join(dir, 'jest.config.json'), JSON.stringify({ rootDir: './app', moduleNameMapper: { '^sum$': '<rootDir>/src/sum.js' } }))
  writeFileSync(join(dir, 'sum.test.js'), "import { value } from 'sum'\ntest('value', () => expect(value).toBe(3))")
  const output = convert(dir, ['sum.test.js'])
  expect(output).not.toContain('TODO')
  expect(readFileSync(join(dir, 'intended.config.ts'), 'utf8')).toContain('./app/src/sum.js')
  expect((await runEvents(dir)).code).toBe(0)
})

intent('ordered Vite array aliases retain the first matching rule', async (_, t) => {
  const dir = tempProject(t)
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'src', 'sum.ts'), 'export const value = 3')
  writeFileSync(join(dir, 'sum.test.ts'), "import { value } from '@lib/sum'\ntest('value', () => expect(value).toBe(3))")
  writeFileSync(join(dir, 'vite.config.mjs'), `export default { resolve: { alias: [
    { find: '@lib', replacement: ${JSON.stringify(join(dir, 'src'))} },
    { find: '@lib/sum', replacement: ${JSON.stringify(join(dir, 'wrong.ts'))} }
  ] } }`)
  expect(convert(dir)).not.toContain('TODO')
  expect((await runEvents(dir)).code).toBe(0)
})

intent('dynamic mappings and conflicting config aliases are TODOs, while existing config and dry runs are preserved', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'sum.test.ts'), "test('value', () => expect(3).toBe(3))")
  const original = 'export default { timeout: 1234 }\n'
  writeFileSync(join(dir, 'intended.config.ts'), original)
  writeFileSync(join(dir, 'vite.config.ts'), `export default { resolve: { alias: { '@': ${JSON.stringify(join(dir, 'src'))}, dynamic: process.env.SOURCE } } }`)
  writeFileSync(join(dir, 'jest.config.cjs'), "module.exports = { moduleNameMapper: { '^@/(.*)$': '<rootDir>/other/$1', '\\\\.(css|scss)$': '<rootDir>/style.cjs' } }")
  const source = readFileSync(join(dir, 'sum.test.ts'), 'utf8')
  convert(dir, ['sum.test.ts', '--dry-run'])
  expect(readFileSync(join(dir, 'sum.test.ts'), 'utf8')).toBe(source)
  expect(existsSync(join(dir, 'sum.intent.ts'))).toBe(false)
  const output = convert(dir)
  expect(readFileSync(join(dir, 'intended.config.ts'), 'utf8')).toBe(original)
  expect(output).toContain('TODO')
  expect(output).toContain('dynamic')
  expect(output).toContain('conflict')
  expect(output).toContain('moduleNameMapper')
})

intent('Vite regex prefixes and narrow-before-broad aliases preserve ordered matches', async (_, t) => {
  const dir = tempProject(t)
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'src', 'sum.ts'), 'export const value = 3')
  writeFileSync(join(dir, 'sum.test.ts'), "import { value } from '@lib/sum'\ntest('value', () => expect(value).toBe(3))")
  writeFileSync(join(dir, 'vite.config.cjs'), `const { resolve: path } = require('node:path')
module.exports = { resolve: { alias: [
  { find: /^@lib\\/(.*)$/, replacement: path(__dirname, 'src/$1.ts') },
  { find: '@lib', replacement: path(__dirname, 'wrong') }
] } }`)
  expect(convert(dir)).not.toContain('TODO')
  const config = readFileSync(join(dir, 'intended.config.ts'), 'utf8')
  expect(config).toContain('./src/*.ts')
  expect((await runEvents(dir)).code).toBe(0)
})

intent('framework aliases override tsconfig defaults, but cross-framework conflicts never fall back silently', (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { paths: { '@/*': ['./fallback/*'], '@/nested/*': ['./nested-fallback/*'], '@shared/*': ['./shared/*'] } } }))
  writeFileSync(join(dir, 'sum.test.ts'), "test('value', () => expect(3).toBe(3))")
  writeFileSync(join(dir, 'vite.config.ts'), `export default { resolve: { alias: { '@': ${JSON.stringify(join(dir, 'src'))} } } }`)
  expect(convert(dir)).not.toContain('TODO')
  const generated = readFileSync(join(dir, 'intended.config.ts'), 'utf8')
  expect(generated).toContain("'@/*': './src/*'")
  expect(generated).not.toContain('nested-fallback')
  // A fresh conversion keeps the existing Intended config untouched, and prints only safe aliases to add.
  writeFileSync(join(dir, 'again.test.ts'), "test('again', () => expect(3).toBe(3))")
  writeFileSync(join(dir, 'jest.config.js'), "export default { moduleNameMapper: { '^@/nested/(.*)$': '<rootDir>/different/$1' } }")
  const output = convert(dir, ['again.test.ts'])
  expect(output).toContain('conflict')
  expect(output).toContain("'@shared/*': './shared/*'")
  expect(output).not.toContain("'@/*': './fallback/*'")
})

intent('regex metacharacters and mutable or environment-dependent configs stay explicit TODOs', (_, t) => {
  for (const config of [
    "export default () => ({ resolve: { alias: {} } })",
    "const aliases = { '@': '/first' }; aliases['@'] = '/second'; export default { resolve: { alias: aliases } }",
    "export default { resolve: { alias: [{ find: /^@\\//i, replacement: '/src' }] } }",
    "export default { resolve: { alias: { '@': './relative' } } }",
  ]) {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'sum.test.js'), "test('value', () => expect(3).toBe(3))")
    writeFileSync(join(dir, 'vite.config.js'), config)
    expect(convert(dir, ['sum.test.js'])).toContain('TODO')
    expect(existsSync(join(dir, 'intended.config.ts'))).toBe(false)
  }
})

intent('a mapped __proto__ name is emitted as an own property rather than prototype syntax', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'sum.js'), 'export const value = 3')
  writeFileSync(join(dir, 'sum.test.js'), "import { value } from '__proto__'\ntest('value', () => expect(value).toBe(3))")
  writeFileSync(join(dir, 'jest.config.js'), "export default { moduleNameMapper: { '^__proto__$': '<rootDir>/sum.js' } }")
  expect(convert(dir, ['sum.test.js'])).not.toContain('TODO')
  expect((await runEvents(dir)).code).toBe(0)
})

intent('Jest ordered prefixes and integer-key Vite objects preserve their original priority', async (_, t) => {
  for (const kind of ['jest', 'vite']) {
    const dir = tempProject(t)
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'src', 'sum.ts'), 'export const value = 3')
    const specifier = kind === 'jest' ? '@lib/sum' : '1/sum'
    writeFileSync(join(dir, 'sum.test.ts'), `import { value } from ${JSON.stringify(specifier)}\ntest('value', () => expect(value).toBe(3))`)
    if (kind === 'jest') writeFileSync(join(dir, 'jest.config.js'), "export default { moduleNameMapper: { '^@lib/(.*)$': '<rootDir>/src/$1', '^@lib/sum$': '<rootDir>/wrong' } }")
    else writeFileSync(join(dir, 'vite.config.js'), `export default { resolve: { alias: { '1/sum': ${JSON.stringify(join(dir, 'wrong'))}, '1': ${JSON.stringify(join(dir, 'src'))} } } }`)
    expect(convert(dir)).not.toContain('TODO')
    expect((await runEvents(dir)).code).toBe(0)
  }
})

intent('ambiguous, malformed, dynamic and unknown ordered configs are reported without guessing', (_, t) => {
  const cases: Array<[Record<string, string>, string]> = [
    [{ 'vite.config.ts': 'export default {}', 'vite.config.js': 'export default {}' }, 'multiple configuration files'],
    [{ 'jest.config.json': '{ broken json' }, 'cannot read'],
    [{ 'jest.config.js': "export default { rootDir: process.env.ROOT, moduleNameMapper: { '^x$': '<rootDir>/x' } }" }, 'dynamic rootDir'],
    [{ 'jest.config.js': "export default { projects: ['./app'], moduleNameMapper: { '^x$': '<rootDir>/x' } }" }, 'Jest projects'],
    [{ 'vite.config.js': "export default { resolve: { alias: [{ find: /^@/, replacement: '/first' }, { find: '@', replacement: '/second' }] } }" }, 'unsupported ordered rule'],
    [{ 'vite.config.js': "import { fileURLToPath } from 'node:url'; function URL() { return new globalThis.URL('./other', import.meta.url) }; export default { resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } } }" }, 'dynamic replacement'],
  ]
  for (const [files, expected] of cases) {
    const dir = tempProject(t)
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source)
    const result = aliasesFromFrameworkConfigs(dir)
    expect(Object.entries(result.alias)).toEqual([])
    expect(result.notes.join('\n')).toContain(expected)
  }
})

intent('a dedicated Vitest configuration takes precedence over Vite configuration', (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'vite.config.js'), `export default { resolve: { alias: { '@': ${JSON.stringify(join(dir, 'vite'))} } } }`)
  writeFileSync(join(dir, 'vitest.config.js'), `export default { resolve: { alias: { '@': ${JSON.stringify(join(dir, 'vitest'))} } } }`)
  const result = aliasesFromFrameworkConfigs(dir)
  expect(result.alias['@/*']).toBe('./vitest/*')
  expect(result.notes).toEqual([])
  expect(result.sources).toEqual(['vitest.config.js resolve.alias'])
})

intent('an asset mapper listed first is reported, and the aliases after it still migrate', (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'jest.config.js'), `module.exports = { moduleNameMapper: { '\\\\.(css|less)$': 'identity-obj-proxy', '\\\\.svg$': '<rootDir>/svg.js', '^@/(.*)$': '<rootDir>/src/$1' } }\n`)
  const result = aliasesFromFrameworkConfigs(dir)
  expect(result.alias).toEqual({ '@/*': './src/*' })
  expect(result.notes).toEqual([
    'jest.config.js:1: moduleNameMapper: asset mapping: Intended does not load CSS or other assets; mock them with mockImport or keep them out of code under test',
    'jest.config.js:1: moduleNameMapper: asset mapping: Intended does not load CSS or other assets; mock them with mockImport or keep them out of code under test',
  ])
})

intent('the test environment carries over from Jest and Vitest configs; others are reported', (_, t) => {
  const cases: Array<[string, string, unknown, string[]]> = [
    ['jest.config.js', "module.exports = { testEnvironment: 'jest-environment-jsdom' }\n", 'jsdom', []],
    ['vitest.config.ts', "import { defineConfig } from 'vitest/config'\nexport default defineConfig({ test: { environment: 'happy-dom' } })\n", 'happy-dom', []],
    ['jest.config.js', "module.exports = { testEnvironment: 'node' }\n", undefined, []],
    ['jest.config.js', "module.exports = { testEnvironment: 'edge-runtime' }\n", undefined, ['jest.config.js:1: testEnvironment: test environment "edge-runtime": Intended has node, jsdom and happy-dom; set environment in intended.config.ts by hand']],
  ]
  for (const [file, text, environment, notes] of cases) {
    const dir = tempProject(t)
    writeFileSync(join(dir, file), text)
    const result = aliasesFromFrameworkConfigs(dir)
    expect(result.environment).toBe(environment)
    expect(result.notes).toEqual(notes)
  }
})

intent('a per-file environment docblock is a TODO', () => {
  const { notes } = transform('/**\n * @vitest-environment happy-dom\n */\ntest("x", () => {})\n', 'd.test.ts')
  expect(notes).toEqual([{ line: 3, message: 'this file asks for the happy-dom test environment; set environment in intended.config.ts, or tag its intents and set environment under projects' }])
})
