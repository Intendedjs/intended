import { intent } from 'intended'
import { http } from '@intendedjs/http'
import { browser, expect } from '@intendedjs/playwright'
import { addToCart, aUser, loggedIn, shop } from '../support.ts'

/** Many users shopping at once: if data leaked between intents, the quantities would be wrong. */
for (const [i, mugs] of [1, 2, 3, 1, 2, 3].entries()) {
  intent(`shopper ${i + 1} sees only their own ${mugs} mug(s)`, { tags: ['e2e'] })
    .given(shop)
    .and(browser())
    .and(aUser())
    .and(loggedIn())
    .when(addToCart(...Array<string>(mugs).fill('Enamel mug')))
    .then(`the cart holds exactly ${mugs}`, ({ page }) => expect(page.getByRole('table', { name: 'Cart' }).locator('tbody td.num').first()).toHaveText(String(mugs)))
    .and('the account has no orders from anyone else', async ({ page, shop }) => {
      const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
      expect((await http(shop.url).with({ cookie }).get<unknown[]>('/api/orders')).body).toEqual([])
    })
}
