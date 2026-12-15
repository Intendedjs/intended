import { intent, expect } from 'intended'
import { finalEnd, fixtureRun, logsOf, stepsOf } from './helpers.ts'

const afterStep = fixtureRun('afterStep', 'after-step')
const statuses = (steps: { status: string }[]) => steps.map((s) => s.status)

intent('afterStep runs after later steps only')
  .given(afterStep)
  .then('the registering step is excluded', ({ afterStep }) =>
    expect(logsOf(afterStep.events, 'runs after later steps only').trim().split('\n')).toEqual(['check:1:passed', 'check:2:passed']),
  )

intent('a throwing afterStep check fails a when and blocks the rest')
  .given(afterStep)
  .then('the when fails with the check error', ({ afterStep }) => {
    const steps = stepsOf(afterStep.events, 'a throwing check fails a passed when and blocks the rest')
    expect(statuses(steps)).toEqual(['passed', 'failed', 'blocked'])
    expect(steps[1]?.error?.message).toBe('page broke')
  })

intent('a throwing afterStep check after a then is soft')
  .given(afterStep)
  .then('the next then still passes', ({ afterStep }) =>
    expect(statuses(stepsOf(afterStep.events, 'a throwing check after a then is soft'))).toEqual(['passed', 'failed', 'passed']),
  )

intent('an afterStep check preserves a failed step error')
  .given(afterStep)
  .then('the original error wins and the check still ran', ({ afterStep }) => {
    const title = 'a check after a failed step is ignored'
    expect(stepsOf(afterStep.events, title)[1]?.error?.message).toBe('expected 1 to be 2')
    expect(logsOf(afterStep.events, title)).toBe('check:1:failed\n')
  })

intent('async afterStep checks are awaited')
  .given(afterStep)
  .then('the async error fails the step', ({ afterStep }) =>
    expect(stepsOf(afterStep.events, 'async checks are awaited')[1]?.error?.message).toBe('async page broke'),
  )

intent('afterStep checks share the step timeout')
  .given(afterStep)
  .then('the when times out', ({ afterStep }) => expect(stepsOf(afterStep.events, 'checks share the step timeout')[1]?.status).toBe('timeout'))

intent('afterStep checks reset between attempts')
  .given(afterStep)
  .then('the first attempt check is gone on retry', ({ afterStep }) => {
    const title = 'checks reset between attempts'
    expect(finalEnd(afterStep.events, title).attempt).toBe(2)
    expect(finalEnd(afterStep.events, title).status).toBe('flaky')
    expect(logsOf(afterStep.events, title)).toBe('attempt:1:calls:1\nattempt:2:calls:0\n')
  })

intent('a failing afterStep check still disposes what the step returned')
  .given(afterStep)
  .then('the resource is disposed', ({ afterStep }) =>
    expect(logsOf(afterStep.events, 'a failing check still disposes what the step returned')).toBe('disposed\n'),
  )
