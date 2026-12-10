import { intent, expect, feature } from 'intended'
import { finalEnd, fixtureRun, logsOf, stepsOf } from './helpers.ts'

const semantics = fixtureRun('semantics', 'semantics')
const statuses = (steps: { status: string }[]) => steps.map((s) => s.status)

feature('Step semantics', () => {
  intent('then steps are soft: every then runs and every failure is reported')
    .given(semantics)
    .when('reading the run', ({ semantics }) => ({ steps: stepsOf(semantics.events, 'then is soft') }))
    .then('all three thens ran', ({ steps }) => expect(statuses(steps)).toEqual(['passed', 'failed', 'passed', 'failed']))
    .and('the intent failed with the first error', ({ semantics }) =>
      expect(finalEnd(semantics.events, 'then is soft').error?.message).toBe('expected 1 to be 2'),
    )

  intent('a given failure blocks the remaining steps')
    .given(semantics)
    .then('later steps are blocked', ({ semantics }) =>
      expect(statuses(stepsOf(semantics.events, 'given failure blocks the rest'))).toEqual(['failed', 'blocked', 'blocked']),
    )

  intent('when.catching stores the error in the context')
    .given(semantics)
    .then('the intent passes', ({ semantics }) => expect(finalEnd(semantics.events, 'catching an expected error').status).toBe('passed'))
    .and('a catching step that does not throw fails', ({ semantics }) =>
      expect(stepsOf(semantics.events, 'catching without a throw fails')[0]?.error?.message).toBe('expected "a good call" to throw, but it returned 42'),
    )

  intent('only plain-object returns merge, later keys win, and then cannot change context')
    .given(semantics)
    .then('class instances are ignored', ({ semantics }) => expect(finalEnd(semantics.events, 'class instance returns are ignored').status).toBe('passed'))
    .and('later keys override', ({ semantics }) => expect(finalEnd(semantics.events, 'later keys override earlier ones').status).toBe('passed'))
    .and('context is frozen', ({ semantics }) => expect(finalEnd(semantics.events, 'context is frozen').status).toBe('passed'))
    .and('then returns are ignored', ({ semantics }) => expect(finalEnd(semantics.events, 'then steps cannot change context').status).toBe('passed'))
    .and('reusable steps merge like inline steps', ({ semantics }) => expect(finalEnd(semantics.events, 'reusable steps').status).toBe('passed'))
})

feature('Cleanup', () => {
  intent('cleanups run in LIFO order and receive the final status')
    .given(semantics)
    .then('b runs before a, and b sees "failed"', ({ semantics }) =>
      expect(logsOf(semantics.events, 'cleanups run LIFO and see the status')).toBe('cleanup b failed\ncleanup a\n'),
    )

  intent('disposable context values are disposed')
    .given(semantics)
    .then('dispose ran', ({ semantics }) => expect(logsOf(semantics.events, 'disposable context values are disposed')).toBe('disposed res\n'))

  intent('a failing cleanup fails an otherwise passing intent')
    .given(semantics)
    .then('the intent failed with a cleanup error', ({ semantics }) => {
      const end = finalEnd(semantics.events, 'a cleanup error fails a passing intent')
      expect(end.status).toBe('failed')
      expect(end.error?.message).toBe('cleanup failed: teardown broke')
    })
})

feature('Timeouts', () => {
  intent('a step timeout fails the intent as timeout and blocks the rest')
    .given(semantics)
    .then('statuses', ({ semantics }) => {
      expect(finalEnd(semantics.events, 'step timeout').status).toBe('timeout')
      expect(statuses(stepsOf(semantics.events, 'step timeout'))).toEqual(['timeout', 'blocked'])
    })

  intent('the abort signal fires when the intent times out')
    .given(semantics)
    .then('the step saw the abort', ({ semantics }) => {
      expect(finalEnd(semantics.events, 'the abort signal fires on timeout').status).toBe('timeout')
      expect(logsOf(semantics.events, 'the abort signal fires on timeout')).toBe('signal aborted\n')
    })
})

feature('Failure details', () => {
  intent('node:assert errors are reported with expected, actual and a diff')
    .given(semantics)
    .when('reading the error', ({ semantics }) => ({ error: finalEnd(semantics.events, 'node:assert errors get a diff').error! }))
    .then('the message is the first line only', ({ error }) => expect(error.message).toBe('Expected values to be strictly deep-equal'))
    .and('it has a diff with expected as - and actual as +', ({ error }) => expect(error.diff).toMatch(/-\s+3\n\+\s+2/))
    .and('it points at the test file', ({ error }) => expect(error.loc).toMatch(/^semantics\.intent\.ts:\d+:\d+$/))

  intent('secrets are redacted in context snapshots')
    .given(semantics)
    .then('password and apiKey are hidden, other keys are kept', ({ semantics }) =>
      expect(finalEnd(semantics.events, 'secrets are redacted in context').context).toEqual({ user: 'ann', password: '[redacted]', apiKey: '[redacted]' }),
    )

  intent('failure locations and stacks contain no framework frames')
    .given(semantics)
    .then('no stack mentions the framework source', ({ semantics }) => {
      const stacks = semantics.events.flatMap((e) => (e.type === 'step:end' && e.error?.stack ? [e.error.stack] : []))
      expect(stacks.length).toBeGreaterThan(0)
      for (const stack of stacks) expect(stack).not.toMatch(/intended\/src|node:internal/)
    })
})

intent('an error from another realm, such as a DOM implementation, keeps its name and location', async () => {
  const { toErrorInfo } = await import('../src/execute.ts')
  const { runInNewContext } = await import('node:vm')
  const info = toErrorInfo(runInNewContext("new TypeError('not of type Event')"), process.cwd())
  expect(info.message).toBe('not of type Event')
  expect(info.name).toBe('TypeError')
})
