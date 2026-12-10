import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { cli, finalEnd, runEvents, tempProject } from './helpers.ts'

for (const pool of ['threads', 'processes']) {
  intent(`runtime skip keeps cleanup, cancellation and failure semantics (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'skip.intent.ts'), `import { intent, expect } from 'intended'
let cleaned = false
intent('skip after caught signal', { retries: 3 }, (_, t) => {
  expect.assertions(10)
  t.cleanup(({ status }) => { expect(status).toBe('skipped'); cleaned = true })
  try { t.skip() } catch {}
})
intent('cleanup ran', () => expect(cleaned).toBe(true))
intent('catching skip').when.catching('skip', (_, t) => t.skip()).then('blocked', () => { throw new Error('ran after skip') })
intent('prior failure wins').then('fails', () => { throw new Error('original failure') }).and('skip', (_, t) => t.skip())
intent('failed cleanup wins', (_, t) => { t.cleanup(() => { throw new Error('cleanup failure') }); t.skip() })
intent('skip in cleanup is invalid', (_, t) => { t.cleanup(() => t.skip()) })
intent.concurrent('callback skip', async (_, t) => {
  setTimeout(() => t.skip(), 2)
  await new Promise(() => {})
})
intent.concurrent('other concurrent intent survives', async () => { await new Promise(resolve => setTimeout(resolve, 15)) })`)
    const result = await runEvents(dir, ['--pool', pool, '--workers', '1'])
    expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
    for (const title of ['skip after caught signal', 'catching skip', 'callback skip']) expect(finalEnd(result.events, title)).toMatchObject({ status: 'skipped', attempt: 1 })
    expect(finalEnd(result.events, 'prior failure wins')).toMatchObject({ status: 'failed', error: { message: 'original failure' } })
    expect(finalEnd(result.events, 'failed cleanup wins').status).toBe('failed')
    expect(finalEnd(result.events, 'skip in cleanup is invalid').error?.message).toContain('only available during intent steps')
    expect(finalEnd(result.events, 'cleanup ran').status).toBe('passed')
    expect(finalEnd(result.events, 'other concurrent intent survives').status).toBe('passed')
    expect(result.events.filter(e => e.type === 'step:end' && e.title === 'blocked')[0]).toMatchObject({ status: 'blocked' })
  })

  intent(`intent retry options and runtime changes respect attempts and repeat (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'retries.intent.ts'), `import { intent, expect } from 'intended'
intent('default budget', (_, t) => expect(t.attempt).toBe(2))
intent('zero override', { retries: 0 }, () => { throw new Error('not retried') })
intent('one override', { retries: 1 }, (_, t) => expect(t.attempt).toBe(2))
intent('persistent runtime budget', { retries: 0 }, (_, t) => {
  if (t.attempt === 1) t.retries(2)
  expect(t.retries()).toBe(2)
  expect(t.attempt).toBe(3)
})
intent('reduced budget', { retries: 3 }, (_, t) => { if (t.attempt === 2) t.retries(0); throw new Error('stop') })
intent('skip after failure', { retries: 2 }, (_, t) => { if (t.attempt === 1) throw new Error('retry'); t.skip() })
let reads = 0
intent('retry getter capture', { get retries() { reads++; return 0 } }, () => expect(reads).toBe(1))
intent('invalid runtime budgets', { retries: 0 }, (_, t) => {
  for (const count of [-1, 0.5, NaN, Infinity]) expect(() => t.retries(count)).toThrow('nonnegative safe integer')
  expect(t.retries()).toBe(0)
})`)
    const result = await runEvents(dir, ['retries.intent.ts', '--pool', pool, '--workers', '1', '--retries', '2'])
    expect(result.events.filter(e => e.type === 'run:error')).toEqual([])
    for (const title of ['default budget', 'one override']) expect(finalEnd(result.events, title)).toMatchObject({ status: 'flaky', attempt: 2 })
    expect(finalEnd(result.events, 'persistent runtime budget')).toMatchObject({ status: 'flaky', attempt: 3 })
    expect(finalEnd(result.events, 'zero override')).toMatchObject({ status: 'failed', attempt: 1 })
    expect(finalEnd(result.events, 'reduced budget')).toMatchObject({ status: 'failed', attempt: 2 })
    expect(finalEnd(result.events, 'skip after failure')).toMatchObject({ status: 'skipped', attempt: 2 })
    expect(finalEnd(result.events, 'invalid runtime budgets').status).toBe('passed')
    expect(finalEnd(result.events, 'retry getter capture').status).toBe('passed')
    const listed = JSON.parse((await cli(dir, ['list', '--json'])).stdout)
    expect(listed.intents.find((item: { title: string }) => item.title === 'zero override')).toMatchObject({ retries: 0 })
    writeFileSync(join(dir, 'repeat.intent.ts'), "import { intent } from 'intended'\nintent('repeat', { retries: 10 }, (_, t) => { t.retries(20); throw new Error('fail') })")
    const repeated = await runEvents(dir, ['repeat.intent.ts', '--pool', pool, '--repeat', '2'])
    expect(finalEnd(repeated.events, 'repeat')).toMatchObject({ status: 'failed', attempt: 2 })
    expect(repeated.events.filter(e => e.type === 'intent:start')).toHaveLength(2)
  })
}

intent('invalid per-intent retry options are discovery errors', async (_, t) => {
  for (const value of ['-1', '0.5', 'NaN', 'Infinity', "'2'"]) {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'invalid.intent.ts'), `import { intent } from 'intended'\nintent('invalid', { retries: ${value} }, () => {})`)
    const result = await runEvents(dir)
    expect(result.code).toBe(1)
    expect(result.events.find(e => e.type === 'run:error')?.message).toContain('retries must be a nonnegative safe integer')
  }
})
