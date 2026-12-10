#!/usr/bin/env node
import { existsSync, globSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { sep } from 'node:path'
import { parseArgs } from 'node:util'
import { intentFileName, transform } from './index.ts'
import { needsTransformTypes } from './transform-types.ts'
import { aliasesFromFrameworkConfigs } from './config-aliases.ts'
import { aliasesFromTsconfig } from './aliases.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'dry-run': { type: 'boolean' }, 'keep-names': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
})

if (values.help || !positionals.length) {
  process.stdout.write(`intended-codemod <files...> [--dry-run] [--keep-names]

Converts describe/it/test suites (Mocha, Jest, Vitest, node:test) to Intended.
Files are rewritten in place and renamed to *.intent.* (a.test.ts → a.intent.ts,
test/a.js → test/a.intent.js) unless --keep-names is set. Files without suites are
left alone. Anything that needs a human is printed as a TODO; changes worth knowing about as a NOTE.

Mocha: npx @intendedjs/codemod 'test/**/*.js'
`)
  process.exit(positionals.length || values.help ? 0 : 2)
}

// Quoted globs reach us unexpanded (and Windows shells never expand them).
// Shown and processed with forward slashes on every OS, like intent IDs.
const files = positionals
  .flatMap((p) => (/[*?[{]/.test(p) ? globSync(p, { exclude: (f) => f === 'node_modules' || f.endsWith(`${sep}node_modules`) }).sort() : [p]))
  .map((f) => f.split(sep).join('/'))
let todos = 0
let problems = 0
let convertedTypeScript = false
let converted = false
const problem = (message: string) => {
  problems++
  process.stderr.write(`error   ${message}\n`)
}
if (!files.length) problem(`no files match ${positionals.join(' ')}`)
for (const file of files) {
  if (!existsSync(file)) {
    problem(`${file}: no such file`)
    continue
  }
  const { code, notes, changed } = transform(readFileSync(file, 'utf8'), file)
  const target = values['keep-names'] ? file : intentFileName(file)
  if (target !== file && existsSync(target)) {
    problem(`${file}: ${target} already exists; not overwriting it`)
    continue
  }
  if (!changed) {
    process.stdout.write(`skip    ${file} (no describe/it found)\n`)
    continue
  }
  if (!values['dry-run']) {
    writeFileSync(file, code)
    if (target !== file) renameSync(file, target)
    converted = true
    if (/\.(ts|mts|tsx)$/.test(file)) convertedTypeScript = true
  }
  process.stdout.write(`convert ${file}${target !== file ? ` → ${target}` : ''}\n`)
  for (const n of notes) process.stdout.write(`  ${n.info ? 'NOTE' : 'TODO'}  ${target}:${n.line}  ${n.message}\n`)
  todos += notes.filter((n) => !n.info).length
}
const tsAliases = converted ? aliasesFromTsconfig(process.cwd()) : undefined
const frameworkAliases = converted ? aliasesFromFrameworkConfigs(process.cwd(), tsAliases) : { alias: {}, sources: [], notes: [], conflicts: new Set<string>() }
const alias = Object.keys(frameworkAliases.alias).length ? frameworkAliases.alias : undefined
const environment = 'environment' in frameworkAliases ? frameworkAliases.environment : undefined
for (const note of frameworkAliases.notes) { process.stdout.write(`  TODO  ${note}\n`); todos++ }
const quote = (value: string) => `'${JSON.stringify(value).slice(1, -1).replaceAll("'", "\\'")}'`
if (convertedTypeScript || alias || environment) {
  // Like the input globs and Intended itself, config paths are relative to the working directory.
  const config = globSync('intended.config.*')[0]
  // Enums and parameter properties anywhere the tests may import need Node's type transform, not just stripping.
  const skip = (f: string) => /(^|[\\/])(node_modules|dist|build|coverage|\.git)$/.test(f)
  const typed = convertedTypeScript ? globSync('**/*.{ts,mts,cts,tsx}', { exclude: skip }).filter((f) => !/\.d\.[cm]?ts$/.test(f)).sort()
    .find((f) => needsTransformTypes(readFileSync(f, 'utf8'), f))?.split(sep).join('/') : undefined
  const options = [
    ...(convertedTypeScript ? ['resolveExtensions: true'] : []),
    ...(typed ? ['transformTypes: true'] : []),
    ...(environment ? [`environment: '${environment}'`] : []),
    ...(alias ? [`alias: { ${Object.entries(alias).map(([k, v]) => `${k === '__proto__' ? `[${quote(k)}]` : quote(k)}: ${quote(v)}`).join(', ')} }`] : []),
  ].join(', ')
  const why = [typed && `${typed} uses enums or parameter properties`, environment && `${environment} from the test environment, installed separately`, tsAliases && 'alias from tsconfig paths', ...frameworkAliases.sources.map(source => `alias from ${source}`)].filter(Boolean).join('; ')
  if (config) {
    process.stdout.write(`  TODO  ${config}: add ${options}${why ? ` (${why})` : ''}\n`)
    todos++
  } else {
    // ESM syntax in a .ts file of a CommonJS package makes Node warn on every run; .mts is ESM wherever it is.
    let esm = false
    try { esm = JSON.parse(readFileSync('package.json', 'utf8')).type === 'module' } catch {}
    const name = esm ? 'intended.config.ts' : 'intended.config.mts'
    writeFileSync(name, `import { defineConfig } from 'intended'\n\nexport default defineConfig({ ${options} })\n`)
    process.stdout.write(`create  ${name} (${options}${why ? `: ${why}` : ''})\n`)
  }
}
if (problems) {
  process.stderr.write(`\n${problems} file(s) not converted.\n`)
  process.exitCode = 1
}
if (todos) process.stdout.write(`\n${todos} item(s) need a manual change.\n`)
else if (!problems) process.stdout.write('\nDone. Nothing needs a manual change.\n')
