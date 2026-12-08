import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, step } from 'intended'
import { finalEnd, runEvents, tempProject } from './helpers.ts'

const CONTAIN = `import { intent, expect } from 'intended'
intent('hangs in a busy loop', { timeout: 200 }).when('spins', () => { for (;;) {} })
intent('crashes its worker').when('exits', () => process.exit(7))
intent('throws asynchronously').when('throws later', () => new Promise((r) => { setTimeout(() => { throw new Error('late boom') }, 5); setTimeout(r, 200) }))
intent('rejects unhandled').when('forgets a promise', () => { Promise.reject(new Error('forgotten')); return new Promise((r) => setTimeout(r, 100)) })
intent('runs after all of that', () => expect(1).toBe(1))
`

const misbehaving = step('a project whose intents hang, crash and throw', (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'contain.intent.ts'), CONTAIN)
  return { dir }
})

intent.each([{ pool: 'threads' }, { pool: 'processes' }])('failures are contained in the $pool pool', (it, row) =>
  it
    .given(misbehaving)
    .when('running in one worker', async ({ dir }) => ({ run: await runEvents(dir, ['--pool', row.pool, '--workers', '1']) }))
    .then('a busy loop is stopped by the coordinator and reported as timeout', ({ run }) => {
      const end = finalEnd(run.events, 'hangs in a busy loop')
      expect(end.status).toBe('timeout')
      expect(end.error?.message).toContain('hard timeout')
    })
    .and('a worker crash is reported as crashed', ({ run }) => {
      const end = finalEnd(run.events, 'crashes its worker')
      expect(end.status).toBe('crashed')
      expect(end.error?.message).toBe('worker exited unexpectedly (code 7)')
    })
    .and('an uncaught exception fails the intent that was running', ({ run }) =>
      expect(finalEnd(run.events, 'throws asynchronously')).toMatchObject({ status: 'failed', error: { message: 'late boom' } }),
    )
    .and('an unhandled rejection fails the intent that was running', ({ run }) =>
      expect(finalEnd(run.events, 'rejects unhandled')).toMatchObject({ status: 'failed', error: { message: 'forgotten' } }),
    )
    .and('the run continues on a replacement worker', ({ run }) => expect(finalEnd(run.events, 'runs after all of that').status).toBe('passed'))
    .and('the summary counts every intent once', ({ run }) => expect(run.events.at(-1)).toMatchObject({ type: 'run:end', total: 5, failed: 4, passed: 1 })),
)
