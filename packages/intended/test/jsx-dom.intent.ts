import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cpSync, mkdirSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { intent, expect, feature } from 'intended'
import { PACKAGE, cli, runEvents, tempProject } from './helpers.ts'

const require = createRequire(import.meta.url)
function link(dir: string, name: string) {
  const file = require.resolve(`${name}/package.json`)
  symlinkSync(file.slice(0, -'/package.json'.length), join(dir, 'node_modules', name), process.platform === 'win32' ? 'junction' : 'dir')
}

for (const pool of ['threads', 'processes'] as const) {
  feature(`JSX and DOM in ${pool}`, () => {
    for (const environment of ['jsdom', 'happy-dom'] as const) {
      intent(`discovers TSX and JSX, runs React interactions and isolates imported DOM references per file (${environment})`, async (_, t) => {
        const dir = tempProject(t)
        for (const name of [environment, 'react', 'react-dom']) link(dir, name)
        // Scoped package directories are easier to resolve through an ESM bridge in this fixture.
        writeFileSync(join(dir, 'testing.mjs'), `export * from ${JSON.stringify(require.resolve('@testing-library/react'))}\n`)
        writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
        writeFileSync(join(dir, 'Counter.tsx'), `import { useState } from 'react'
export function Counter({ label }: { label: string }) {
  const [count, setCount] = useState(0)
  return <button onClick={() => setCount(count + 1)}>{label}: {count}</button>
}
`)
        for (const ext of ['tsx', 'jsx']) writeFileSync(join(dir, `counter-${ext}.intent.${ext}`), `import { intent, expect } from 'intended'
import { render, screen, fireEvent, cleanup } from './testing.mjs'
import { Counter } from './Counter${ext === 'tsx' ? '' : '.jsx'}'
const importedDocument = document
intent('click ${ext}', (_, t) => {
  t.cleanup(cleanup)
  expect(document).toBe(importedDocument)
  expect(document.body.children.length).toBe(0)
  render(<><Counter label="Clicks" /></>)
  fireEvent.click(screen.getByRole('button', { name: 'Clicks: 0' }))
  expect(screen.getByRole('button').textContent).toBe('Clicks: 1')
  expect(new Event('change')).toBeInstanceOf(window.Event)
  expect(location.href).toBe('http://localhost/')
  expect(setTimeout).toBe(process.getBuiltinModule('node:timers').setTimeout)
  let received = false
  const listener = () => { received = true }
  globalThis.addEventListener('probe', listener)
  globalThis.dispatchEvent(new Event('probe'))
  globalThis.removeEventListener('probe', listener)
  expect(received).toBe(true)
  expect(addEventListener).toBe(addEventListener)
  // Node defines these classes too; the DOM rejects Node's instances.
  let detail
  document.body.addEventListener('ping', (e) => { detail = e.detail })
  document.body.dispatchEvent(new CustomEvent('ping', { detail: 42 }))
  expect(detail).toBe(42)
  const controller = new AbortController()
  let clicks = 0
  document.body.addEventListener('click', () => clicks++, { signal: controller.signal })
  controller.abort()
  document.body.click()
  expect(clicks).toBe(0)
  const input = document.createElement('input')
  input.type = 'file'
  const file = new File(['x'], 'a.txt')
  Object.defineProperty(input, 'files', { value: [file] })
  expect(new FormData().append('f', file)).toBe(undefined)
})
`)
        writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1, environment: '${environment}', resolveExtensions: true }`)
        const run = await runEvents(dir)
        expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
        expect(run.events.filter(e => e.type === 'intent:end' && e.status !== 'passed')).toEqual([])
        expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
        expect(run.code).toBe(0)
        expect(run.stderr).toBe('')
      })
    }

    intent('classic JSX uses inherited tsconfig factories and keeps source locations', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'base.json'), JSON.stringify({ compilerOptions: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Fragment' } }))
      writeFileSync(join(dir, 'tsconfig.json'), '{"extends":"./base.json"}')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1 }`)
      writeFileSync(join(dir, 'classic.intent.tsx'), `import { intent, expect } from 'intended'
const h = (tag, props, ...children) => ({ tag, children })
const Fragment = 'fragment'
intent('classic', () => {
  expect(<><span>Hello</span></>).toEqual({ tag: 'fragment', children: [{ tag: 'span', children: ['Hello'] }] })
})
intent('original location', () => {
  expect(<span>hello</span>).toBe(null)
})
`)
      const listed = await cli(dir, ['list', '--json'])
      expect(listed.code).toBe(0)
      expect(JSON.parse(listed.stdout).intents).toHaveLength(2)
      const run = await runEvents(dir)
      expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(run.events.at(-1)).toMatchObject({ passed: 1, failed: 1 })
      const failure = run.events.find(e => e.type === 'step:end' && e.error)
      expect(failure).toMatchObject({ error: { loc: expect.stringMatching(/^classic\.intent\.tsx:8:/) } })
    })

    intent('automatic import sources, JSX module mocks, inline snapshots and coverage use original source', async (_, t) => {
      const dir = tempProject(t)
      mkdirSync(join(dir, 'node_modules', 'custom-jsx'))
      writeFileSync(join(dir, 'node_modules', 'custom-jsx', 'package.json'), '{"type":"module","exports":{"./jsx-runtime":"./index.js"}}')
      writeFileSync(join(dir, 'node_modules', 'custom-jsx', 'index.js'), 'export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx; export const Fragment = "fragment"')
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"jsx":"react-jsx","jsxImportSource":"custom-jsx"}}')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1 }`)
      writeFileSync(join(dir, 'label.ts'), "export const label = 'real'\n")
      writeFileSync(join(dir, 'View.tsx'), `import { label } from './label.ts'
type Props = { show: boolean }
export function View({ show }: Props) {
  if (show) return <span>{label}</span>
  return <p>hidden</p>
}
export function Unused() {
  return <em>unused</em>
}
`)
      writeFileSync(join(dir, 'view.intent.tsx'), `import { intent, expect, mockImport } from 'intended'
import { View } from './View.tsx'
intent('renders', async () => {
  const { View: Mocked } = await mockImport('./View.tsx', { './label.ts': { label: 'mocked' } })
  expect(Mocked({ show: true }).props.children).toBe('mocked')
  expect(View({ show: true }).props.children).toMatchInlineSnapshot()
})
`)
      const run = await runEvents(dir, ['--coverage'])
      expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
      expect(run.code).toBe(0)
      const text = readFileSync(join(dir, 'view.intent.tsx'), 'utf8')
      expect(text).toContain("toMatchInlineSnapshot(`real`)")
      expect((await runEvents(dir)).code).toBe(0)
      const lcov = readFileSync(join(dir, '.intended', 'coverage', 'lcov.info'), 'utf8')
      const view = lcov.split('end_of_record').find(record => record.includes('View.tsx'))!
      expect(view).toMatch(/DA:4,[1-9]/)
      expect(view).toContain('DA:5,0')
      expect(view).toContain('DA:8,0')
      expect(view).not.toMatch(/^DA:2,/m)
    })

    intent('DOM intent isolation resets globals and document between intents', async (_, t) => {
      const dir = tempProject(t)
      link(dir, 'happy-dom')
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1, projects: { dom: { environment: 'happy-dom', isolation: 'intent' } } }`)
      writeFileSync(join(dir, 'dom.intent.ts'), `import { intent, expect } from 'intended'
for (const n of [1, 2]) intent.concurrent('fresh ' + n, { tags: ['dom'] }, () => {
  expect(document.body.innerHTML).toBe('')
  expect(globalThis.leftover).toBe(undefined)
  document.body.innerHTML = '<p>left over</p>'
  globalThis.leftover = true
})
`)
      const run = await runEvents(dir, ['--tag', 'dom'])
      expect(run.events.at(-1)).toMatchObject({ passed: 2, failed: 0 })
      expect(run.code).toBe(0)
    })

    intent('invalid environments and malformed JSX produce useful errors', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'invalid.intent.tsx'), 'export const broken = <span></p>')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', environment: 'invalid' }`)
      const invalid = await runEvents(dir)
      expect(invalid.code).toBe(2)
      expect(invalid.events).toContainEqual(expect.objectContaining({ type: 'run:error', message: expect.stringContaining('unknown environment') }))
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}' }`)
      const malformed = await runEvents(dir)
      expect(malformed.code).toBe(1)
      expect(malformed.events).toContainEqual(expect.objectContaining({ type: 'run:error', message: expect.stringContaining('invalid.intent.tsx:1:') }))
    })

    intent('missing DOM dependency has an actionable load error and node stays the default', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'node.intent.ts'), `import { intent, expect } from 'intended'
intent('node', () => expect(typeof document).toBe('undefined'))
`)
      expect((await runEvents(dir, ['--pool', pool])).code).toBe(0)
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', environment: 'jsdom' }`)
      const run = await runEvents(dir, [], { NODE_PATH: '' })
      expect(run.code).toBe(1)
      expect(run.events.filter(e => e.type === 'run:error').map(e => e.message).join('\n')).toContain('Install jsdom in your project')
    })
  })
}

intent('a standalone Node suite needs no compiler and JSX explains the optional peer', async (_, t) => {
  const dir = tempProject(t)
  const standalone = join(dir, 'standalone')
  mkdirSync(standalone)
  cpSync(join(PACKAGE, 'src'), join(standalone, 'src'), { recursive: true })
  cpSync(join(PACKAGE, 'package.json'), join(standalone, 'package.json'))
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'node.intent.ts'), "import { intent } from 'intended'; intent('node', () => {})")
  writeFileSync(join(dir, 'jsx.intent.tsx'), "import { intent } from 'intended'; intent('jsx', () => <p />)")
  const run = (path: string) => promisify(execFile)(process.execPath, [join(standalone, 'src', 'cli.ts'), path, '--reporter', 'ndjson'], {
    cwd: dir, env: { ...process.env, CI: '', NODE_PATH: '' },
  })
  expect((await run('node.intent.ts')).stdout).toContain('"passed":1')
  let failure: { code?: number; stdout?: string } = {}
  try { await run('jsx.intent.tsx') } catch (error) { failure = error as typeof failure }
  expect(failure.code).toBe(1)
  expect(failure.stdout).toContain('Install typescript in your project to run JSX')
})
