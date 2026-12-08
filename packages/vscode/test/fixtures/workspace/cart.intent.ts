import { intent, feature, expect } from 'intended'
import { total } from './src/cart.ts'

feature('Cart', () => {
  intent('totals add up')
    .given('two items', () => ({ items: [2, 3] }))
    .when('totalling them', ({ items }) => ({ sum: total(items) }))
    .then('the sum is 5', ({ sum }) => expect(sum).toBe(5))

  intent('a discount applies')
    .given('a cart of 10', () => ({ items: [10] }))
    .then('the total is 9', ({ items }) => {
      console.log('checking the discount')
      expect(total(items)).toBe(9)
    })

  intent.skip('gift cards', () => {})
})
