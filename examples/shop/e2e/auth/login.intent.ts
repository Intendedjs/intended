import { intent, feature } from 'intended'
import { browser, expect } from '@intendedjs/playwright'
import { aUser, shop } from '../support.ts'

const e2e = { tags: ['e2e'] }

feature('Logging in', () => {
  intent('a user logs in through the form', e2e)
    .given(shop)
    .and(browser())
    .and(aUser())
    .when('the user submits the login form', async ({ page, shop, user }) => {
      await page.goto(`${shop.url}/login`)
      await page.getByLabel('Email').fill(user.email)
      await page.getByLabel('Password').fill(user.password)
      await page.getByRole('button', { name: 'Log in' }).click()
    })
    .then('the products page opens', ({ page }) => expect(page.getByRole('heading', { name: 'Products' })).toBeVisible())
    .and('the header shows who is logged in', ({ page, user }) => expect(page.getByRole('navigation', { name: 'Main' })).toContainText(user.email))

  intent('a wrong password is refused with an alert', e2e)
    .given(shop)
    .and(browser())
    .and(aUser())
    .when('the user types the wrong password', async ({ page, shop, user }) => {
      await page.goto(`${shop.url}/login`)
      await page.getByLabel('Email').fill(user.email)
      await page.getByLabel('Password').fill('wrong')
      await page.getByRole('button', { name: 'Log in' }).click()
    })
    .then('an alert explains the problem', ({ page }) => expect(page.getByRole('alert')).toHaveText('Invalid email or password'))
    .and('the user stays on the login page', ({ page }) => expect(page).toHaveURL(/\/login$/))

  intent('a protected page sends the user to log in and back', e2e)
    .given(shop)
    .and(browser())
    .and(aUser())
    .when('the user opens the cart while logged out', ({ page, shop }) => page.goto(`${shop.url}/cart`))
    .and('logs in', async ({ page, user }) => {
      await page.getByLabel('Email').fill(user.email)
      await page.getByLabel('Password').fill(user.password)
      await page.getByRole('button', { name: 'Log in' }).click()
    })
    .then('the cart page opens', ({ page }) => expect(page.getByRole('heading', { name: 'Your cart' })).toBeVisible())
})
