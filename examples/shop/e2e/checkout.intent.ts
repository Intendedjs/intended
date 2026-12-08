import { intent, feature, expect as check } from 'intended'
import { http } from '@intendedjs/http'
import { browser, expect } from '@intendedjs/playwright'
import { addToCart, aUser, loggedIn, shop } from './support.ts'

const e2e = { tags: ['e2e'] }

feature('Checkout', () => {
  intent('a free user buys a mug at full price', e2e)
    .given(shop)
    .and(browser())
    .and(aUser({ plan: 'free' }))
    .and(loggedIn())
    .when(addToCart('Enamel mug'))
    .then('the cart total is $18.00', ({ page }) => expect(page.getByTestId('total')).toHaveText('$18.00'))
    .and('there is no discount line', ({ page }) => expect(page.getByTestId('discount')).toHaveCount(0))

  intent('a pro user gets 10% off and the order is confirmed', e2e)
    .given(shop)
    .and(browser())
    .and(aUser({ plan: 'pro' }))
    .and(loggedIn())
    .when(addToCart('Logo tee', 'Canvas cap'))
    .and('the user buys the cart', ({ page }) => page.getByRole('button', { name: 'Buy' }).click())
    .then('the order is confirmed', ({ page }) => expect(page.getByRole('status')).toHaveText('Order confirmed'))
    .and('the order total includes the discount', ({ page }) => expect(page.getByRole('main')).toContainText('total $43.20'))
    .and('the order is recorded for this user only', async ({ page, shop }) => {
      const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
      const orders = await http(shop.url).with({ cookie }).get<Array<{ total: number }>>('/api/orders')
      expect(orders.body).toHaveLength(1)
      expect(orders.body[0]!.total).toBe(4320)
    })

  intent('the cart shows subtotal, pro discount and total', e2e)
    .given(shop)
    .and(browser())
    .and(aUser({ plan: 'pro' }))
    .and(loggedIn())
    .when(addToCart('Logo tee', 'Canvas cap'))
    .then('subtotal', ({ page }) => expect(page.getByTestId('subtotal')).toHaveText('$48.00'))
    .and('discount', ({ page }) => expect(page.getByTestId('discount')).toHaveText('−$4.80'))
    .and('total', ({ page }) => expect(page.getByTestId('total')).toHaveText('$43.20'))

  intent('an empty cart offers a way back to the products', e2e)
    .given(shop)
    .and(browser())
    .and(aUser())
    .and(loggedIn())
    .when('the user opens the cart', ({ page, shop }) => page.goto(`${shop.url}/cart`))
    .then('it says the cart is empty', ({ page }) => expect(page.getByRole('main')).toContainText('Your cart is empty.'))
    .and('it links to the products', ({ page }) => expect(page.getByRole('main').getByRole('link', { name: 'Browse products' })).toBeVisible())
})

feature('Accessibility', () => {
  intent('the home page has a clear structure', e2e)
    .given(shop)
    .and(browser())
    .when('a visitor opens the home page', ({ page, shop }) => page.goto(shop.url))
    // Playwright's toMatchAriaSnapshot only runs inside its own runner; core expect gives a line diff instead.
    .then('landmarks, heading and links are exposed', async ({ page }) =>
      check(await page.locator('body').ariaSnapshot()).toBe(
        [
          '- banner:',
          '  - link "Intended Shop":',
          '    - /url: /',
          '  - navigation "Main":',
          '    - link "Products":',
          '      - /url: /products',
          '    - link "Cart":',
          '      - /url: /cart',
          '    - link "Log in":',
          '      - /url: /login',
          '- main:',
          '  - heading "Intended Shop" [level=1]',
          '  - paragraph: Small goods for people who write tests first.',
          '  - paragraph:',
          '    - link "Browse products":',
          '      - /url: /products',
        ].join('\n'),
      ),
    )

  intent('the layout does not overflow on a phone', e2e)
    .given(shop)
    .and(browser({ viewport: { width: 375, height: 667 } }))
    .and(aUser({ plan: 'pro' }))
    .and(loggedIn())
    .when(addToCart('Logo tee'))
    .then('nothing scrolls sideways', async ({ page }) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375))
})
