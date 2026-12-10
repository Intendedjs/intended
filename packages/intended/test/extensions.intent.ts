import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { intent, expect, feature } from 'intended'
import { extensionCandidates } from '../src/resolve.ts'
import { runEvents, tempProject } from './helpers.ts'

intent('TypeScript resolution candidates have a stable order', () => {
  expect(extensionCandidates('/src/math')).toEqual(['/src/math.ts', '/src/math.mts', '/src/math.tsx', '/src/math.jsx', '/src/math/index.ts', '/src/math/index.tsx', '/src/math/index.jsx'])
  expect(extensionCandidates('/src/math.js')).toEqual(['/src/math.ts', '/src/math.tsx', '/src/math.js.ts', '/src/math.js.mts', '/src/math.js.tsx', '/src/math.js.jsx', '/src/math.js/index.ts', '/src/math.js/index.tsx', '/src/math.js/index.jsx'])
  expect(extensionCandidates('/src/math.mjs')).toEqual(['/src/math.mts', '/src/math.mjs.ts', '/src/math.mjs.mts', '/src/math.mjs.tsx', '/src/math.mjs.jsx', '/src/math.mjs/index.ts', '/src/math.mjs/index.tsx', '/src/math.mjs/index.jsx'])
})

for (const pool of ['threads', 'processes'] as const) {
  feature(`TypeScript imports in ${pool}`, () => {
    intent('resolution is off by default and hints only when a TypeScript target exists', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'math.ts'), 'export const value = 3\n')
      for (const name of ['math', 'nothing']) writeFileSync(join(dir, `${name}.intent.ts`), `import './${name}'\n`)
      const run = await runEvents(dir, ['--pool', pool])
      const errors = run.events.filter((e) => e.type === 'run:error')
      expect(run.code).toBe(1)
      expect(errors).toHaveLength(2)
      expect(errors.find((e) => e.file === 'math.intent.ts')?.message).toContain("\nSet resolveExtensions: true in intended.config.ts to import './math' without its extension.")
      expect(errors.find((e) => e.file === 'nothing.intent.ts')?.message).toContain('Cannot find module')
      expect(errors.find((e) => e.file === 'nothing.intent.ts')?.message).not.toContain('resolveExtensions')
    })

    intent('opt-in resolves TypeScript imports transitively and preserves real JavaScript', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { resolveExtensions: true, pool: '${pool}', workers: 2 }\n`)
      writeFileSync(join(dir, 'math.ts'), "import { value } from './util'\nexport const result: number = value\n")
      writeFileSync(join(dir, 'util.ts'), 'export const value = 3\n')
      writeFileSync(join(dir, 'esm.mts'), 'export const result = 3\n')
      writeFileSync(join(dir, 'plain.js'), 'export const result = 3\n')
      writeFileSync(join(dir, 'plain.ts'), 'throw new Error("plain.js must win")\n')
      mkdirSync(join(dir, 'lib'))
      writeFileSync(join(dir, 'lib/index.ts'), 'export const result = 3\n')
      mkdirSync(join(dir, 'test'))
      const specs = ['./math', './math.js', './lib', './esm', './esm.mjs', './plain.js', './math?version=1', pathToFileURL(join(dir, 'math')).href, pathToFileURL(join(dir, 'math')).pathname, '../math']
      for (const [i, spec] of specs.entries()) {
        const file = join(dir, i === specs.length - 1 ? 'test/parent.intent.ts' : `${i}.intent.ts`)
        writeFileSync(file, `import { intent, expect } from 'intended'\nimport { result } from ${JSON.stringify(spec)}\nintent('loads ${i}', () => expect(result).toBe(3))\n`)
      }
      const run = await runEvents(dir)
      expect(run.events.filter((e) => e.type === 'run:error')).toEqual([])
      expect(run.code).toBe(0)
      expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: specs.length, failed: 0 })
    })

    intent('bare specifiers keep the normal Node error', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { resolveExtensions: true, pool: '${pool}' }\n`)
      writeFileSync(join(dir, 'missing-package.ts'), 'export const value = 3\n')
      writeFileSync(join(dir, 'bare.intent.ts'), "import 'missing-package'\n")
      writeFileSync(join(dir, 'nothing.intent.ts'), "import './nothing'\n")
      const run = await runEvents(dir)
      const errors = run.events.filter((e) => e.type === 'run:error')
      const error = errors.find((e) => e.file === 'bare.intent.ts')
      expect(run.code).toBe(1)
      expect(errors).toHaveLength(2)
      expect(error?.message).toContain("Cannot find package 'missing-package'")
      expect(error?.stack).toContain('ERR_MODULE_NOT_FOUND')
      expect(errors.find((e) => e.file === 'nothing.intent.ts')?.message).toContain('Cannot find module')
      expect(errors.every((e) => !e.message.includes('resolveExtensions'))).toBe(true)
    })
  })
}

intent('resolveExtensions can be selected through a project tag', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'intended.config.ts'), 'export default { projects: { unit: { resolveExtensions: true } } }\n')
  writeFileSync(join(dir, 'math.ts'), 'export const result = 3\n')
  writeFileSync(join(dir, 'math.intent.ts'), "import { intent, expect } from 'intended'\nimport { result } from './math'\nintent('loads', { tags: ['unit'] }, () => expect(result).toBe(3))\n")
  const run = await runEvents(dir, ['--tag', 'unit'])
  expect(run.code).toBe(0)
  expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 1 })
})
