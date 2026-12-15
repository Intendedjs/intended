import { intent, expect, feature } from 'intended'

feature('Cart', () => {
  feature('Discounts', () => {
    intent('ten percent off', () => expect(48 * 0.1).toBeCloseTo(4.8))
    intent('free shipping', () => expect(1).toBe(2))
  })
})

intent("quotes ' pipes | [brackets]", () => expect(true).toBe(true))

intent.skip('gift wrapping').then('is not built yet', () => {})
intent.todo('loyalty points')

intent('checkout without a session')
  .given('no session', () => {
    throw new Error('no session')
  })
  .when('checking out', () => {})
  .then('an order exists', () => {})

intent('logs while adding', () => {
  console.log('hello from cart')
})
