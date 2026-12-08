import assert from 'node:assert'
import { intent, expect, step } from 'intended'

intent('then is soft')
  .given('a number', () => ({ n: 1 }))
  .then('first check fails', ({ n }) => expect(n).toBe(2))
  .and('second check passes', ({ n }) => expect(n).toBe(1))
  .and('third check fails', ({ n }) => expect(n).toBe(3))

intent('given failure blocks the rest')
  .given('setup breaks', () => {
    throw new Error('setup broke')
  })
  .when('acting', () => {})
  .then('checking', () => {})

intent('catching an expected error')
  .when.catching('a bad call', () => {
    throw new TypeError('bad input')
  })
  .then('the error is in context', ({ error }) => expect(error).toBeInstanceOf(TypeError))

intent('catching without a throw fails').when.catching('a good call', () => 42)

intent('cleanups run LIFO and see the status')
  .given('resource a', (_, t) => {
    t.cleanup(() => console.log('cleanup a'))
  })
  .and('resource b', (_, t) => {
    t.cleanup(({ status }) => console.log(`cleanup b ${status}`))
  })
  .then('fails', () => {
    throw new Error('boom')
  })

intent('disposable context values are disposed')
  .given('a disposable', () => ({ res: { [Symbol.dispose]: () => console.log('disposed res') } }))
  .then('passes', () => {})

intent('class instance returns are ignored')
  .given('returns a Map', () => new Map([[1, 2]]))
  .then('context is empty', (ctx) => expect(Object.keys(ctx)).toEqual([]))

intent('later keys override earlier ones')
  .given('x is 1', () => ({ x: 1 }))
  .and('x is 2', () => ({ x: 2 }))
  .then('x is 2', ({ x }) => expect(x).toBe(2))

intent('context is frozen')
  .given('x', () => ({ x: 1 }))
  .then('assignment throws', (ctx) =>
    expect(() => {
      ;(ctx as { x: number }).x = 2
    }).toThrow(),
  )

intent('then steps cannot change context')
  .given('x is 1', () => ({ x: 1 }))
  .then('returns an object', () => ({ x: 99 }))
  .and('x is still 1', ({ x }) => expect(x).toBe(1))

intent('step timeout')
  .when('slow step', () => new Promise((r) => setTimeout(r, 2_000)), { timeout: 50 })
  .then('never reached', () => {})

intent('the abort signal fires on timeout', { timeout: 100 }).when(
  'waits on the signal',
  (_, t) =>
    new Promise((_, reject) =>
      t.signal.addEventListener('abort', () => {
        console.log('signal aborted')
        reject(t.signal.reason)
      }),
    ),
)

const anAccount = (balance: number) => step(`an account with $${balance}`, () => ({ balance }))
intent('reusable steps').given(anAccount(5)).then('the balance is 5', ({ balance }) => expect(balance).toBe(5))

intent('node:assert errors get a diff').then('deep equal', () => assert.deepStrictEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] }))

intent('a cleanup error fails a passing intent')
  .given('a broken teardown', (_, t) =>
    t.cleanup(() => {
      throw new Error('teardown broke')
    }),
  )
  .then('passes', () => {})

intent('secrets are redacted in context')
  .given('credentials', () => ({ user: 'ann', password: 'hunter2', apiKey: 'k-123' }))
  .then('fails', () => {
    throw new Error('show me the context')
  })
