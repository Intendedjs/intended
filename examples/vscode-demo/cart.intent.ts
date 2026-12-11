import { expect, feature, intent, step } from 'intended'
import { total } from './src/cart.ts'

const aCart = step('a cart with a book and a notebook', () => ({ prices: [1200, 350] }))

feature('Shopping cart', () => {
  intent('adds item prices', { tags: ['checkout'] })
    .given(aCart)
    .when('calculating the total', ({ prices }) => ({ amount: total(prices) }))
    .then('charges 1550 cents', ({ amount }) => expect(amount).toBe(1550))

  intent('an empty cart costs nothing', { tags: ['checkout'] })
    .given('an empty cart', () => ({ prices: [] as number[] }))
    .when('calculating the total', ({ prices }) => ({ amount: total(prices) }))
    .then('charges zero cents', ({ amount }) => expect(amount).toBe(0))

  intent('rejects negative prices', { tags: ['validation'] })
    .given('a negative price', () => ({ price: -100 }))
    .then('rejects the cart', ({ price }) => expect(() => total([price])).toThrow('Prices must be non-negative integer cents'))

  intent('rejects fractional cents', { tags: ['validation'] })
    .given('a fractional cent', () => ({ price: 12.5 }))
    .then('rejects the cart', ({ price }) => expect(() => total([price])).toThrow('Prices must be non-negative integer cents'))
})
