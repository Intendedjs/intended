import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { runEvents, tempProject } from './helpers.ts'

const docs = readFileSync(new URL('../../../docs/writing-intents.md', import.meta.url), 'utf8')
function example(name: 'shared' | 'fresh'): string {
  const block = new RegExp(`<!-- changing-mocks:${name}:start -->\\n\x60\x60\x60ts\\n([\\s\\S]*?)\x60\x60\x60\\n<!-- changing-mocks:${name}:end -->`).exec(docs)?.[1]
  if (!block) throw new Error(`missing changing-mocks ${name} example`)
  return block
}

for (const pool of ['threads', 'processes'] as const) {
  intent(`the shared mock example changes behavior without re-imports and restores after failure (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1 }`)
    writeFileSync(join(dir, 'db.ts'), "export const load = (): string => 'real'\n")
    writeFileSync(join(dir, 'checkout.ts'), `import { load } from './db.ts'
globalThis.checkoutLoads = (globalThis.checkoutLoads ?? 0) + 1
export let calls = 0
export const checkout = () => { calls++; return load() }
`)
    writeFileSync(join(dir, 'shared.intent.ts'), example('shared') + `
intent('the graph was loaded once and kept its module state', { tags: ['serial'] }, () => {
  expect(globalThis.checkoutLoads).toBe(1)
  expect(app.calls).toBe(2)
  expect(load).not.toHaveBeenCalled()
})
intent('a failed assertion still restores the shared spy', { tags: ['serial'] })
  .given(sharedCheckout)
  .when('the database changes', ({ load }) => load.mock.mockImplementation(() => 'failing'))
  .then('a deliberate failure', ({ checkout }) => expect(checkout()).toBe('not failing'))
intent('cleanup ran even after the failure', { tags: ['serial'] }, () => {
  expect(load).not.toHaveBeenCalled()
  expect(app.checkout()).toBe('real')
  expect(globalThis.checkoutLoads).toBe(1)
})
`)
    const run = await runEvents(dir)
    expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(run.events.filter(e => e.type === 'intent:end' && e.status !== 'passed')).toEqual([
      expect.objectContaining({ title: 'a failed assertion still restores the shared spy', status: 'failed' }),
    ])
    expect(run.events.at(-1)).toMatchObject({ passed: 4, failed: 1 })
    expect(run.code).toBe(1)
    expect(run.stderr).toBe('')
  })

  intent(`the fresh mock example isolates concurrent intents and removes mocks only in new generations (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'intended.config.ts'), `export default { pool: '${pool}', workers: 1 }`)
    writeFileSync(join(dir, 'db.ts'), "export const load = (): string => 'real'\n")
    writeFileSync(join(dir, 'checkout.ts'), `import { load } from './db.ts'
export let calls = 0
export const checkout = () => { calls++; return load() }
`)
    writeFileSync(join(dir, 'fresh.intent.ts'), example('fresh') + `
intent.concurrent('the helper resets module state')
  .given(aCheckout('first'))
  .and('the first graph is used', ({ app }) => expect(app.checkout()).toBe('first'))
  .and(aCheckout('second'))
  .then('the second graph starts fresh', ({ app }) => {
    expect(app.calls).toBe(0)
    expect(app.checkout()).toBe('second')
  })
intent.concurrent('an unmocked generation leaves the old mock unchanged')
  .given(aCheckout('kept'))
  .and('keep the first graph', ({ app }) => ({ mockedApp: app }))
  .and(aCheckout())
  .then('each graph retains its own dependency and state', ({ app, mockedApp }) => {
    expect(mockedApp.checkout()).toBe('kept')
    expect(app.checkout()).toBe('real')
    expect(mockedApp.checkout()).toBe('kept')
    expect(mockedApp.calls).toBe(2)
    expect(app.calls).toBe(1)
  })
`)
    const run = await runEvents(dir)
    expect(run.events.filter(e => e.type === 'run:error')).toEqual([])
    expect(run.events.filter(e => e.type === 'intent:end' && e.status !== 'passed')).toEqual([])
    expect(run.events.at(-1)).toMatchObject({ passed: 4, failed: 0 })
    expect(run.code).toBe(0)
    expect(run.stderr).toBe('')
  })
}
