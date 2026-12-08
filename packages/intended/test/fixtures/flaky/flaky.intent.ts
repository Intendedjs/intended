import { intent, expect } from 'intended'

intent('fails on the first attempt only').then('passes from attempt 2', (_, t) => {
  if (t.attempt === 1) throw new Error('first attempt fails')
})

intent('coin flip').then('lands heads', (_, t) => expect(t.random()).toBeLessThan(0.5))

intent('always fails').then('nope', () => expect(1).toBe(2))

intent('stable', () => expect(1).toBe(1))
