// Browser benchmark: the same page tests under Playwright Test and under Intended with @intendedjs/playwright, timed
// end to end. Each test loads a small page with setContent, clicks a button and checks the result (no web server).
// Usage: pnpm bench:browser [--files 12] [--per-file 10] [--runs 5]
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { files: { type: 'string', default: '12' }, 'per-file': { type: 'string', default: '10' }, runs: { type: 'string', default: '5' } } })
const FILES = Number(values.files)
const PER_FILE = Number(values['per-file'])
const RUNS = Number(values.runs)
const WORKERS = Math.max(1, availableParallelism() - 1)
const REPO = fileURLToPath(new URL('..', import.meta.url))
const PLAYWRIGHT = join(REPO, 'packages/playwright')
const PW_TEST = join(PLAYWRIGHT, 'node_modules/@playwright/test')
const CLI = join(REPO, 'packages/intended/src/cli.ts')
const link = (from: string, to: string) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir')

const html = `<main><h1>Counter</h1><button>Add</button><output>0</output><script>let n = 0; document.querySelector('button').onclick = () => { document.querySelector('output').textContent = String(++n) }</script></main>`
const cases = Array.from({ length: PER_FILE }, (_, i) => i)
const root = mkdtempSync(join(tmpdir(), 'intended-bench-browser-'))
const project = (name: string, files: (f: number) => [string, string], extra: Record<string, string> = {}) => {
  const dir = join(root, name)
  mkdirSync(join(dir, 'node_modules/@playwright'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  link(PW_TEST, join(dir, 'node_modules/@playwright/test'))
  for (let f = 0; f < FILES; f++) writeFileSync(join(dir, files(f)[0]), files(f)[1])
  for (const [file, text] of Object.entries(extra)) writeFileSync(join(dir, file), text)
  return dir
}

const playwrightDir = project('playwright', (f) => [`s${f}.spec.js`, `import { test, expect } from '@playwright/test'\nconst html = ${JSON.stringify(html)}\n${cases.map((i) => `test('case ${i}', async ({ page }) => { await page.setContent(html); for (let k = 0; k < ${(i % 3) + 1}; k++) await page.getByRole('button', { name: 'Add' }).click(); await expect(page.locator('output')).toHaveText('${(i % 3) + 1}') })`).join('\n')}\n`], {
  // Playwright Test's defaults, made explicit: Chromium only, no retries, trace off.
  'playwright.config.js': `export default { testMatch: '*.spec.js', reporter: 'dot', projects: [{ name: 'chromium', use: { browserName: 'chromium' } }] }\n`,
})
const intendedFiles = (f: number): [string, string] => [`s${f}.intent.js`, `import { intent } from 'intended'\nimport { browser, expect } from '@intendedjs/playwright'\nconst html = ${JSON.stringify(html)}\n${cases.map((i) => `intent('case ${i}').given(browser()).when('the visitor adds ${(i % 3) + 1}', async ({ page }) => { await page.setContent(html); for (let k = 0; k < ${(i % 3) + 1}; k++) await page.getByRole('button', { name: 'Add' }).click() }).then('the count shows', ({ page }) => expect(page.locator('output')).toHaveText('${(i % 3) + 1}'))`).join('\n')}\n`]
const intendedDir = (name: string) => {
  const dir = project(name, intendedFiles)
  mkdirSync(join(dir, 'node_modules/@intendedjs'), { recursive: true })
  link(join(REPO, 'packages/intended'), join(dir, 'node_modules/intended'))
  link(PLAYWRIGHT, join(dir, 'node_modules/@intendedjs/playwright'))
  return dir
}

type Runner = { label: string; cwd: string; args: string[] }
const runners: Runner[] = [
  // Default trace mode is on-first-retry: with no retries, like Playwright Test, nothing is recorded.
  { label: 'intended (default)', cwd: intendedDir('intended'), args: [CLI, '--reporter', 'compact'] },
  { label: 'playwright test (default: half the cores)', cwd: playwrightDir, args: [join(PW_TEST, 'cli.js'), 'test'] },
  // Intended's default worker count (cores - 1), to separate runner overhead from parallelism.
  { label: `playwright test (--workers ${WORKERS})`, cwd: playwrightDir, args: [join(PW_TEST, 'cli.js'), 'test', '--workers', String(WORKERS)] },
]

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
console.log(`suite: ${FILES} files × ${PER_FILE} page tests, median of ${RUNS} runs after 1 warm-up`)
console.log(`machine: ${cpus()[0]?.model ?? 'unknown CPU'}, ${availableParallelism()} cores, Node ${process.version}, Playwright ${JSON.parse(spawnSync(process.execPath, ['-p', `JSON.stringify(require(${JSON.stringify(join(PW_TEST, 'package.json'))}).version)`], { encoding: 'utf8' }).stdout)}`)

const rows: Array<{ label: string; ms?: number; error?: string }> = []
for (const r of runners) {
  const times: number[] = []
  let error: string | undefined
  for (let i = 0; i <= RUNS && !error; i++) {
    const start = performance.now()
    const res = spawnSync(process.execPath, r.args, { cwd: r.cwd, encoding: 'utf8', env: { ...process.env, CI: '1', NO_COLOR: '1' } })
    if (res.status !== 0) error = `exit ${res.status}: ${(res.stderr || res.stdout).trim().split('\n').slice(-3).join(' | ')}`
    else if (i > 0) times.push(performance.now() - start)
  }
  rows.push(error ? { label: r.label, error } : { label: r.label, ms: Math.round(median(times)) })
}

const fastest = Math.min(...rows.flatMap((r) => (r.ms ? [r.ms] : [])))
const width = Math.max(...rows.map((r) => r.label.length))
console.log(`\n${'runner'.padEnd(width)}  ${'median'.padStart(8)}  vs fastest`)
for (const r of rows) console.log(`${r.label.padEnd(width)}  ${r.ms ? `${r.ms}ms`.padStart(8) : '       -'}  ${r.ms ? `${(r.ms / fastest).toFixed(2)}×` : r.error}`)
rmSync(root, { recursive: true, force: true })
if (rows.some((r) => r.error)) process.exitCode = 1
