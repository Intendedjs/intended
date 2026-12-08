import { intent, feature } from 'intended'
import { http } from '@intendedjs/http'
import { browser, expect } from '@intendedjs/playwright'
import { aUser, loggedIn, shop } from './support.ts'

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

  intent('a cached session skips the login form for the same user', e2e)
    .given(shop)
    .and(aUser())
    .and(browser())
    .and(loggedIn())
    .when('a second browser context logs in as the same user', async (ctx, t) => {
      const second = await browser().run({}, t)
      await loggedIn().run({ ...ctx, ...second }, t)
      await second.page.goto(`${ctx.shop.url}/products`)
      return { second: second.page }
    })
    .then('the second page is logged in', ({ second }) => expect(second.getByRole('heading', { name: 'Products' })).toBeVisible())
    .and('the server saw exactly one login', async ({ second, shop }) => {
      const me = await http(shop.url).with({ cookie: (await second.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ') }).get<{ logins: number }>('/api/me')
      expect(me.body.logins).toBe(1)
    })
})
