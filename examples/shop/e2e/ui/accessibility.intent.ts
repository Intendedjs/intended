import { intent, feature, expect as check } from 'intended'
import { browser, expect } from '@intendedjs/playwright'
import { addToCart, aUser, loggedIn, shop } from '../support.ts'

const e2e = { tags: ['e2e'] }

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
