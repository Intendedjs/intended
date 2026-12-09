import { intent, steps, expect, type IntentStart } from 'intended'
import { total } from '../src/cart.ts'

export const aCartOfTwo = steps('a cart of two', (it) =>
  it
    .given('a mug', () => ({ items: [4] }))
    .and('a pen', ({ items }) => ({ items: [...items, 1] })),
)

export const aValidTotal = steps('a valid total', (it: IntentStart<{ items: number[] }>) =>
  it
    .then('it is positive', ({ items }) => expect(total(items)).toBeGreaterThan(0))
    .and('it is 6', ({ items }) => expect(total(items)).toBe(6)),
)

export const checkoutRules = () => intent('an empty cart totals 0', () => expect(total([])).toBe(0))
