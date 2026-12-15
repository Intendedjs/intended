import { intent, expect } from 'intended'

const calls: string[] = []

intent('runs after later steps only')
  .given('a check', (_, t) => {
    calls.length = 0
    t.afterStep(({ index, status }) => calls.push(`check:${index}:${status}`))
    t.cleanup(() => calls.forEach((call) => console.log(call)))
  })
  .when('acting', () => {})
  .then('checking', () => {})

intent('a throwing check fails a passed when and blocks the rest')
  .given('a throwing check', (_, t) => {
    t.afterStep(() => { throw new Error('page broke') })
  })
  .when('acting', () => {})
  .then('blocked', () => {})

intent('a throwing check after a then is soft')
  .given('a check that throws once', (_, t) => {
    t.afterStep(({ index }) => {
      if (index === 1) throw new Error('page broke')
    })
  })
  .then('first check', () => {})
  .and('second check', () => {})

intent('a check after a failed step is ignored')
  .given('a throwing check', (_, t) => {
    t.afterStep(({ index, status }) => {
      console.log(`check:${index}:${status}`)
      throw new Error('page broke')
    })
  })
  .then('fails itself', () => expect(1).toBe(2))

intent('async checks are awaited')
  .given('an async check', (_, t) => {
    t.afterStep(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      throw new Error('async page broke')
    })
  })
  .when('acting', () => {})

intent('checks share the step timeout')
  .given('a slow check', (_, t) => {
    t.afterStep(() => new Promise((resolve) => setTimeout(resolve, 500)))
  })
  .when('acting', () => {}, { timeout: 100 })

intent('checks reset between attempts')
  .given('a check on the first attempt only', (_, t) => {
    t.retries(1)
    calls.length = 0
    if (t.attempt === 1) t.afterStep(() => calls.push('check'))
    t.cleanup(() => console.log(`attempt:${t.attempt}:calls:${calls.length}`))
  })
  .then('passes on retry', (_, t) => expect(t.attempt).toBe(2))

intent('a failing check still disposes what the step returned')
  .given('a throwing check', (_, t) => {
    t.afterStep(() => { throw new Error('page broke') })
  })
  .when('opening a resource', () => ({ resource: { [Symbol.dispose]: () => console.log('disposed') } }))
  .then('blocked', () => {})
