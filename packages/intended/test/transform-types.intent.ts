import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, feature } from 'intended'
import { CLI, runEvents, tempProject } from './helpers.ts'

const declarations = [
  ['enum', 'export enum Color { Red, Blue }\nexport const value = Color.Blue\n'],
  ['parameter', 'export class Box { constructor(public value: number) {} }\nexport const value = new Box(1).value\n'],
] as const

for (const pool of ['threads', 'processes'] as const) {
  feature(`TypeScript transforms in ${pool}`, () => {
    for (const tagged of [false, true]) {
      intent(`enum and parameter properties load with ${tagged ? 'project' : 'config'} opt-in`, async (_, t) => {
        const dir = tempProject(t)
        writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
        writeFileSync(join(dir, 'intended.config.ts'), `export default ${JSON.stringify({ pool, workers: 1, ...(tagged ? { projects: { unit: { transformTypes: true } } } : { transformTypes: true }) })}\n`)
        for (const [name, source] of declarations) {
          writeFileSync(join(dir, `${name}.ts`), source)
          writeFileSync(join(dir, `${name}.intent.ts`), `import { intent, expect } from 'intended'\nimport { value } from './${name}.ts'\nintent('${name} loads', { tags: ['unit'] }, () => {\n  expect(value).toBe(1)\n  expect(process.execArgv.filter(arg => arg === '--experimental-transform-types')).toHaveLength(1)\n})\n`)
        }
        const run = await runEvents(dir, tagged ? ['--tag', 'unit'] : [])
        expect(run.events.filter((e) => e.type === 'run:error')).toEqual([])
        expect(run.code).toBe(0)
        expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 0 })
        expect(run.stderr).toBe('')
        expect(run.events.filter((e) => e.type === 'log')).toEqual([])
      })
    }

    intent('unsupported syntax fails with the transformTypes hint by default', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      for (const [name, source] of declarations) {
        writeFileSync(join(dir, `${name}.ts`), source)
        writeFileSync(join(dir, `${name}.intent.ts`), `import './${name}.ts'\n`)
      }
      const run = await runEvents(dir, ['--pool', pool])
      const errors = run.events.filter((e) => e.type === 'run:error')
      expect(run.code).toBe(1)
      expect(errors).toHaveLength(2)
      for (const error of errors) expect(error.message).toContain('\nSet transformTypes: true in intended.config.ts to run enums and parameter properties.')
      expect(run.stderr).toBe('')
      expect(run.events.filter((e) => e.type === 'log')).toEqual([])
    })

    intent('imports used only as types are dropped, as tsc and esbuild do, and hinted without transformTypes', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'shapes.ts'), 'export type Shape = { size: number }\nexport interface Named { name: string }\nexport const unit = 1\n')
      writeFileSync(join(dir, 'only-types.ts'), "export type Id = string\nthrow new Error('a module of types only is never loaded')\n")
      // Mixed: one value and two type-only names from one module, an alias, and a whole type-only import.
      writeFileSync(join(dir, 'area.ts'), [
        "import { Shape, unit, Named as N } from './shapes.ts'",
        "import {",
        "  Id,",
        "} from './only-types.ts'",
        "export const area = (s: Shape, n?: N, id?: Id): number => s.size * s.size * unit",
      ].join('\n') + '\n')
      writeFileSync(join(dir, 'area.intent.ts'), "import { intent, expect } from 'intended'\nimport { area } from './area.ts'\nintent('area', () => expect(area({ size: 3 })).toBe(9))\n")
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', transformTypes: true }`)
      const run = await runEvents(dir)
      expect(run.events.filter((e) => e.type === 'run:error')).toEqual([])
      expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 })
      expect(run.stderr).toBe('')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}' }`)
      const errors = (await runEvents(dir)).events.filter((e) => e.type === 'run:error') as { message: string }[]
      expect(errors).toHaveLength(1)
      expect(errors[0]!.message).toMatch(/does not provide an export named '(Shape|Id)'/)
      expect(errors[0]!.message).toContain('\nSet transformTypes: true in intended.config.ts to drop imports used only as types.')
    })

    intent('files importing one failing module in a worker each get the hint once', async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1 }`)
      // Through a re-export, as a library's tests import its index: Node then rethrows one cached error object.
      writeFileSync(join(dir, 'box.ts'), declarations[1][1])
      writeFileSync(join(dir, 'index.ts'), "export * from './box.ts'\n")
      for (const name of ['a', 'b', 'c']) writeFileSync(join(dir, `${name}.intent.ts`), `import './index.ts'\n`)
      const errors = (await runEvents(dir)).events.filter((e) => e.type === 'run:error') as { message: string }[]
      expect(errors.map((e) => e.message.split('Set transformTypes').length - 1)).toEqual([1, 1, 1])
    })
  })
}

for (const pool of ['threads', 'processes'] as const) {
  for (const inherited of ['NODE_OPTIONS', 'execArgv'] as const) {
    intent(`${pool} workers inherit ${inherited} without adding a second transform flag`, async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1, transformTypes: true }`)
      writeFileSync(join(dir, 'enum.intent.ts'), `import { intent, expect } from 'intended'
enum Color { Red, Blue }
class Box { constructor(public value: number) {} }
intent('inherited transform', () => {
  expect(new Box(Color.Blue).value).toBe(1)
  expect(process.execArgv.filter(arg => arg === '--experimental-transform-types')).toHaveLength(${inherited === 'execArgv' ? 1 : 0})
})
`)
      // The driver silences the coordinator's warning; worker warnings must still be suppressed by Intended.
      writeFileSync(join(dir, 'run.mjs'), `process.removeAllListeners('warning')
process.on('warning', warning => {
  if (warning.name !== 'ExperimentalWarning' || !warning.message.startsWith('Transform Types is')) process.stderr.write(String(warning))
})
const { run } = await import('intended/api')
const result = await run({}, event => console.log(JSON.stringify(event)))
process.exitCode = result.exitCode
`)
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [
        ...(inherited === 'execArgv' ? ['--experimental-transform-types'] : []), join(dir, 'run.mjs'),
      ], { cwd: dir, env: { ...process.env, CI: '', NODE_OPTIONS: inherited === 'NODE_OPTIONS' ? '--experimental-transform-types' : '' } })
      const events = stdout.trim().split('\n').map((line) => JSON.parse(line))
      expect(events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 })
      expect(stdout).not.toContain('ExperimentalWarning')
      expect(stderr).toBe('')
    })
  }

  intent(`${pool} workers preserve unrelated experimental warnings`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', transformTypes: true }`)
    writeFileSync(join(dir, 'warning.intent.ts'), `import { intent } from 'intended'
intent('warning', async () => {
  process.emitWarning('another experimental feature', 'ExperimentalWarning')
  await new Promise(resolve => setImmediate(resolve))
})
`)
    const run = await runEvents(dir)
    expect(run.code).toBe(0)
    expect(run.stderr).toBe('')
    const logs = run.events.flatMap((e) => e.type === 'log' ? [e.text] : []).join('')
    expect(logs).toContain('ExperimentalWarning: another experimental feature')
    expect(logs).not.toContain('Transform Types')
  })
}

// A thread inherits process-wide Node flags only when not given execArgv; passing them explicitly throws.
for (const transformTypes of [false, true]) {
  intent(`threads keep working when Intended runs under --expose-gc${transformTypes ? ' with transformTypes' : ''}`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: 'threads', transformTypes: ${transformTypes} }\n`)
    writeFileSync(join(dir, 'gc.intent.ts'), `import { intent, expect } from 'intended'\nintent('runs', () => expect(1).toBe(1))\n`)
    const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', CLI, '--reporter', 'ndjson'], { cwd: dir, env: { ...process.env, CI: '' } })
    const events = stdout.trim().split('\n').map((line) => JSON.parse(line))
    expect(events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 })
  })
}
