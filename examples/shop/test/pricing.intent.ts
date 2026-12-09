import { expect, feature, intent, step, steps, type IntentStart } from 'intended'
import { priceCart, PRODUCTS, type Plan } from '../src/server.ts'

type Item = { productId: string; qty: number }
type Quote = ReturnType<typeof priceCart>

/** A cart ready to price. Returning `{ items }` is what puts `items` on the context. */
const aCart = (title: string, items: Item[]) => step(title, () => ({ items }))

const aTeeAndACap = aCart('a tee and a cap', [
  { productId: 'tee', qty: 1 },
  { productId: 'cap', qty: 1 },
])

/** Checks shared by every quote. A group is one kind of step, so this one is added with `.then()`. */
const holdsTogether = steps('the quote holds together', (it: IntentStart<{ quote: Quote }>) =>
  it
    .then('the total is the subtotal minus the discount', ({ quote }) => expect(quote.total).toBe(quote.subtotal - quote.discount))
    .and('nothing is negative', ({ quote }) => {
      expect(quote.discount).toBeGreaterThanOrEqual(0)
      expect(quote.total).toBeGreaterThanOrEqual(0)
    }),
)

feature('Pricing', () => {
  // One intent per row. `$plan` and `$qty` are filled from the row. A leading digit (`$18`) would be left as text.
  intent.each<{ plan: Plan; qty: number; discount: number; total: number }>([
    { plan: 'free', qty: 1, discount: 0, total: 1800 },
    { plan: 'pro', qty: 2, discount: 360, total: 3240 },
  ])('a $plan member buying $qty mug(s)', ({ plan, qty, discount, total }) => {
    expect(priceCart([{ productId: 'mug', qty }], plan)).toEqual({ subtotal: 1800 * qty, discount, total })
  })

  intent('a pro member gets 10% off a tee and a cap')
    .given(aTeeAndACap)
    .when('the cart is priced', ({ items }) => ({ quote: priceCart(items, 'pro') }))
    .then(holdsTogether)
    .and('the numbers match the checkout page', ({ quote }) => expect(quote).toEqual({ subtotal: 4800, discount: 480, total: 4320 }))

  intent('an unknown product is refused')
    .when.catching('pricing a product id that is not in the catalog', () => priceCart([{ productId: 'nope', qty: 1 }], 'free'))
    .then('it throws', ({ error }) => expect(error).toBeInstanceOf(TypeError))

  intent('the catalog is the product list the pages sell')
    .then('it matches', () => expect(PRODUCTS.map((p) => ({ id: p.id, name: p.name, price: p.price }))).toMatchSnapshot('catalog'))

  intent('a free quote has no discount')
    .given(aTeeAndACap)
    .when('priced', ({ items }) => ({ quote: priceCart(items, 'free') }))
    .then('discount is zero and the money fields are numbers', ({ quote }) =>
      expect(quote).toEqual({ subtotal: expect.any(Number), discount: 0, total: expect.any(Number) }),
    )
})
