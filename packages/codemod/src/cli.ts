#!/usr/bin/env node
import { existsSync, globSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { sep } from 'node:path'
import { parseArgs } from 'node:util'
import { intentFileName, transform } from './index.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'dry-run': { type: 'boolean' }, 'keep-names': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
})

if (values.help || !positionals.length) {
  process.stdout.write(`intended-codemod <files...> [--dry-run] [--keep-names]

Converts describe/it/test suites (Mocha, Jest, Vitest, node:test) to Intended.
Files are rewritten in place and renamed to *.intent.* (a.test.ts → a.intent.ts,
test/a.js → test/a.intent.js) unless --keep-names is set. Files without suites are
left alone. Anything that needs a human is printed as a TODO.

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
  }
  process.stdout.write(`convert ${file}${target !== file ? ` → ${target}` : ''}\n`)
  for (const n of notes) process.stdout.write(`  TODO  ${target}:${n.line}  ${n.message}\n`)
  todos += notes.length
}
if (problems) {
  process.stderr.write(`\n${problems} file(s) not converted.\n`)
  process.exitCode = 1
}
if (todos) process.stdout.write(`\n${todos} item(s) need a manual change.\n`)
else if (!problems) process.stdout.write('\nDone. Nothing needs a manual change.\n')
