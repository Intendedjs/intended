import { intent, expect } from 'intended'
import { aProject, runEvents } from './helpers.ts'

intent.each([{ pool: 'threads' }, { pool: 'processes' }])('t.mock is private to each intent and restored afterwards ($pool)', (it, { pool }) =>
  it
    .given(aProject('mocks'))
    .when('running the mocks fixture', async ({ dir }) => ({ run: await runEvents(dir, ['--pool', pool, '--isolation', 'serial']) }))
    .then('all intents pass', ({ run }) => expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 5, failed: 0 }))
    .and("loading node:test never starts its own runner (only Node's experimental-API warning is logged)", ({ run }) => {
      expect(run.stderr).toBe('')
      const logs = run.events.flatMap((e) => (e.type === 'log' ? [e.text] : []))
      expect(logs.filter((text) => !text.includes('ExperimentalWarning: The MockTimers API'))).toEqual([])
    }),
)
