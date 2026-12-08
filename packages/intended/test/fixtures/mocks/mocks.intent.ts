import { intent, expect } from 'intended'

export const clock = { now: () => 'real' }
export const seen: string[] = []

intent('a spy records calls')
  .given('a spy', (_, t) => ({ spy: t.mock.fn((n: number) => n * 2) }))
  .when('calling it', ({ spy }) => ({ result: spy(21) }))
  .then('it returns and records', ({ spy, result }) => {
    expect(result).toBe(42)
    expect(spy.mock.callCount()).toBe(1)
    expect(spy.mock.calls[0]!.arguments).toEqual([21])
  })

intent('a mocked method is visible to cleanups')
  .given('clock.now is mocked', (_, t) => {
    t.mock.method(clock, 'now', () => 'mocked')
    t.cleanup(() => void seen.push(clock.now()))
  })
  .then('the code sees the mock', () => expect(clock.now()).toBe('mocked'))

intent('the next intent sees the original again', () => {
  expect(clock.now()).toBe('real')
  expect(seen).toEqual(['mocked'])
})

intent('fake timers advance on demand')
  .given('fake timers', (_, t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const fired: number[] = []
    setTimeout(() => fired.push(1), 60_000)
    return { fired, tick: (ms: number) => t.mock.timers.tick(ms) }
  })
  .when('a minute passes instantly', ({ tick }) => tick(60_000))
  .then('the timer fired', ({ fired }) => expect(fired).toEqual([1]))

intent('real timers are back afterwards', () => new Promise<void>((resolve) => setTimeout(resolve, 5)))
