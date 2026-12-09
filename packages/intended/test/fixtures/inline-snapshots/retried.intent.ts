import { intent, expect } from 'intended'

intent('retried', (_, t) => {
  expect(t.attempt === 1 ? 'first attempt' : 'final attempt').toMatchInlineSnapshot()
  if (t.attempt === 1) throw new Error('fails once')
})
