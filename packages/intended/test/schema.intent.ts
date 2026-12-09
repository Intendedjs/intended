import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { intent, expect } from 'intended'
import { aProject, runEvents } from './helpers.ts'

const require = createRequire(import.meta.url)
const Ajv2020 = require('ajv/dist/2020').default as new (o: object) => { compile(schema: object): ((data: unknown) => boolean) & { errors?: unknown } }
const schema = JSON.parse(readFileSync(new URL('../schema/events.v1.json', import.meta.url), 'utf8')) as object
const validate = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(schema)

for (const { fixture, args } of [
  { fixture: 'basic', args: [] },
  { fixture: 'semantics', args: ['--pool', 'processes'] },
  { fixture: 'flaky', args: ['--retries', '1', '--seed', '3'] },
  { fixture: 'declaration', args: [] },
  { fixture: 'envs', args: [] },
  { fixture: 'snapshots', args: [] },
]) {
  intent(`every event from the ${fixture} fixture matches the JSON Schema`)
    .given(aProject(fixture))
    .when('running with the ndjson reporter', async ({ dir }) => ({ run: await runEvents(dir, args) }))
    .then('the stream is non-trivial', ({ run }) => expect(run.events.length).toBeGreaterThan(3))
    .and('each event validates', ({ run }) => {
      for (const event of run.events) {
        if (!validate(event)) throw new Error(`invalid ${JSON.stringify(event)}\n${JSON.stringify(validate.errors, null, 2)}`)
      }
    })
    .and('the stream starts with run:start or run:error and ends with run:end', ({ run }) => {
      expect(['run:start', 'run:error']).toContain(run.events[0]!.type)
      expect(run.events.at(-1)!.type).toBe('run:end')
    })
}
