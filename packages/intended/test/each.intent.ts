import { intent, expect, feature, type RunEvent } from 'intended'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { aProject, cli, runEvents, tempProject } from './helpers.ts'

const finals = (events: RunEvent[]) => Object.fromEntries(events.flatMap((e) => (e.type === 'intent:end' && e.final ? [[e.title, e]] : [])))
const loadErrors = (events: RunEvent[]) => events.flatMap((e) => (e.type === 'run:error' ? [e.message] : []))

feature('Table intents', () => {
  intent('each row is an intent with the row as its starting context')
    .given(aProject('each'))
    .when('running the table fixture', async ({ dir }) => ({ run: await runEvents(dir, ['table.intent.ts']) }))
    .then('every row ran under its own title', ({ run }) =>
      expect(Object.keys(finals(run.events)).sort()).toEqual(
        ['3 is below 4', '4 is below 4', 'adding 1 and 2', 'adding 2 and 2', 'ada pays $5', 'row 0 is x', 'row 1 is y', 'skipped 1'].sort(),
      ),
    )
    .and('steps see the row merged with what earlier steps returned', ({ run }) => {
      const end = finals(run.events)
      expect(end['ada pays $5']!.status).toBe('passed')
      expect(end['adding 1 and 2']!.status).toBe('passed')
      expect(end['row 1 is y']!.status).toBe('passed')
    })
    .and('a failing row shows its row in the context', ({ run }) => expect(finals(run.events)['4 is below 4']).toMatchObject({ status: 'failed', context: { value: 4 } }))
    .and('intent.skip.each skips every row', ({ run }) => expect(finals(run.events)['skipped 1']!.status).toBe('skipped'))

  intent('step titles interpolate nested keys, and $$ is a literal $')
    .given(aProject('each'))
    .when('listing', async ({ dir }) => ({
      list: JSON.parse((await cli(dir, ['list', '--json', 'table.intent.ts'])).stdout) as { intents: { title: string; steps: { title: string }[] }[] },
    }))
    .then('the row values are in the step titles', ({ list }) =>
      expect(list.intents.find((i) => i.title === 'ada pays $5')!.steps.map((s) => s.title)).toEqual(['a cart of 5', 'ada pays', '$5 is paid']),
    )

  intent('a key missing from the row or an empty table is a load error')
    .given(aProject('each'))
    .when('running the broken files', async ({ dir }) => ({ run: await runEvents(dir, ['typo.intent.ts', 'empty.intent.ts']) }))
    .then('a typo names the key and the keys the row has', ({ run }) =>
      expect(loadErrors(run.events)).toContain('failed to load typo.intent.ts: "uses $b": $b is not in the row (keys: a). Write $$ for a literal $.'),
    )
    .and('an empty table says so', ({ run }) => expect(loadErrors(run.events)).toContain('failed to load empty.intent.ts: intent.each("nothing") needs a non-empty array of rows'))
})

intent('options after the function are a load error instead of being ignored', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'late.intent.ts'), "import { intent } from 'intended'\nintent('slow', () => {}, { timeout: 40 })\n")
  writeFileSync(join(dir, 'late-each.intent.ts'), "import { intent } from 'intended'\nintent.each([1])('row $value', () => {}, { timeout: 40 })\n")
  const run = await runEvents(dir)
  expect(loadErrors(run.events)).toEqual(expect.arrayContaining([
    'failed to load late.intent.ts: intent("slow"): options go before the function, as intent(title, options, fn)',
    'failed to load late-each.intent.ts: intent("row $value"): options go before the function, as intent(title, options, fn)',
  ]))
})
