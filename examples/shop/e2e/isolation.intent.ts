import { intent } from 'intended'
import { http } from '@intendedjs/http'
import { browser, expect } from '@intendedjs/playwright'
import { addToCart, aUser, loggedIn, shop } from './support.ts'

/** Many users shopping at once: if data leaked between intents, the quantities would be wrong. */
intent.each([1, 2, 3, 1, 2, 3].map((mugs, i) => ({ shopper: i + 1, mugs })))('shopper $shopper sees only their own $mugs mug(s)', (it, row) =>
  it
    .given(shop)
    .and(browser())
    .and(aUser())
    .and(loggedIn())
    .when(addToCart(...Array<string>(row.mugs).fill('Enamel mug')))
    .then(`the cart holds exactly ${row.mugs}`, ({ page }) => expect(page.getByRole('table', { name: 'Cart' }).locator('tbody td.num').first()).toHaveText(String(row.mugs)))
    .and('the account has no orders from anyone else', async ({ page, shop }) => {
      const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
      expect((await http(shop.url).with({ cookie }).get<unknown[]>('/api/orders')).body).toEqual([])
    }),
  { tags: ['e2e'] },
)
