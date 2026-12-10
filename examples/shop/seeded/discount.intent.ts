import { intent } from 'intended'
import { browser, expect } from '@intendedjs/playwright'
import { addToCart, aUser, loggedIn, shop } from '../e2e/support.ts'

// Seeded failure for the agent demo: the expectation is wrong on purpose (10% of $48.00 is $4.80).
// Run it with: npx intended --config intended.seeded.config.ts
intent('the pro discount is shown on the cart', { tags: ['seeded'] })
  .given(shop)
  .and(browser({ trace: 'retain-on-failure' }))
  .and(aUser({ plan: 'pro' }))
  .and(loggedIn())
  .when(addToCart('Logo tee', 'Canvas cap'))
  .then('the discount is $5.00', ({ page }) => expect(page.getByTestId('discount')).toHaveText('−$5.00', { timeout: 1_000 }))
