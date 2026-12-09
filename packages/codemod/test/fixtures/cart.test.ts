import { describe, it, test, expect, beforeEach } from 'vitest'

const total = (prices: number[]) => prices.reduce((a, b) => a + b, 0)

describe('cart', () => {
  let items: number[] = []
  beforeEach(() => {
    items = [1, 2]
  })

  it('sums prices', () => {
    expect(total([1, 2, 3])).toBe(6)
  })

  describe('when empty', () => {
    test('the total is zero', () => {
      expect(total([])).toBe(0)
    })
  })

  it('waits for async work', async () => {
    await new Promise((r) => setTimeout(r, 5))
    expect(total([5])).toBe(5)
  }, 2000)

  it.skip('applies coupons', () => {})
  it.todo('charges tax')
  it.each([[1, 1]])('identity %i', (a, b) => expect(a).toBe(b))
  it.each([
    { prices: [1, 2], sum: 3 },
    { prices: [], sum: 0 },
  ])('$prices.length prices add up to $sum, $#', ({ prices, sum }) => expect(total(prices)).toBe(sum))
  test.each`
    price | count | sum
    ${2}  | ${3}  | ${6}
    ${5}  | ${0}  | ${0}
  `('$count at $price costs $sum', ({ price, count, sum }) => expect(total(Array(count).fill(price))).toBe(sum))
  it.each([1, 2])('waits for %i', (n, done) => setTimeout(done, n))
})
