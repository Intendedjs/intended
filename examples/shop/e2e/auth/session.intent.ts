import { intent, feature } from 'intended'
import { http } from '@intendedjs/http'
import { browser, expect } from '@intendedjs/playwright'
import { aUser, loggedIn, shop } from '../support.ts'

const e2e = { tags: ['e2e'] }

feature('Sessions', () => {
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
