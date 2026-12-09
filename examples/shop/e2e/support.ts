import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { defineEnvironment, step, steps, type IntentStart, type Tools } from 'intended'
import { http } from '@intendedjs/http'
import { browser, expect, session, type BrowserContext, type Page } from '@intendedjs/playwright'
import { createShop, type Plan } from '../src/server.ts'

const servers = new Map<string, Server>()

/** The shop, started once per run by the coordinator. Workers receive `{ url }`. */
export const shop = defineEnvironment('shop', {
  scope: 'run',
  async setup() {
    const server = createShop()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    servers.set(url, server)
    return { url }
  },
  teardown: ({ url }) => new Promise<void>((resolve) => servers.get(url)!.close(() => resolve())),
})

export type User = { email: string; password: string; plan: Plan }
type ShopCtx = { shop: { url: string } }

/** Seeds a user through the API. The email is namespaced per intent, so parallel intents never share data. */
export const aUser = ({ plan = 'free' }: { plan?: Plan } = {}) =>
  step(`a ${plan} user`, async ({ shop }: ShopCtx, t: Tools) => {
    const user: User = { email: `${t.namespace}@example.test`, password: 'correct horse battery', plan }
    const res = await http(shop.url).post('/api/users', user)
    if (res.status !== 201) throw new Error(`seeding ${user.email} failed: ${res.status} ${res.text}`)
    return { user }
  })

/** Logs in through the real form once per user per worker; later intents reuse the cookies. */
export const loggedIn = () =>
  session<ShopCtx & { user: User; page: Page; context: BrowserContext }>(
    ({ user }) => user.email,
    async ({ page, shop, user }) => {
      await page.goto(`${shop.url}/login`)
      await page.getByLabel('Email').fill(user.email)
      await page.getByLabel('Password').fill(user.password)
      await page.getByRole('button', { name: 'Log in' }).click()
      await page.waitForURL('**/products')
    },
    'the user is logged in',
  )

/** Adds products by name through the UI. */
export const addToCart = (...names: string[]) =>
  step(`the user adds ${names.join(' and ')} to the cart`, async ({ page, shop }: ShopCtx & { page: Page }) => {
    for (const name of names) {
      await page.goto(`${shop.url}/products`)
      await page.getByRole('button', { name: `Add ${name} to cart` }).click()
      await page.waitForURL('**/cart')
    }
  })

/**
 * Shared setup, as one group: the shop, a fresh browser, a seeded user on `plan`, logged in. Each step still runs and
 * reports on its own, and the VS Code Testing view shows them under the group, opening this file.
 */
export const aLoggedInShopper = (plan: Plan = 'free') =>
  steps(`a logged-in ${plan} shopper`, (it) => it.given(shop).and(browser()).and(aUser({ plan })).and(loggedIn()))

/** Shared checks for the cart page's summary, added with `.then()`. */
export const theCartShows = (summary: { subtotal: string; discount?: string; total: string }) =>
  steps(`the cart shows a total of ${summary.total}`, (it: IntentStart<{ page: Page }>) =>
    it
      .then(`the subtotal is ${summary.subtotal}`, ({ page }) => expect(page.getByTestId('subtotal')).toHaveText(summary.subtotal))
      .and(summary.discount ? `the discount is ${summary.discount}` : 'there is no discount line', ({ page }) =>
        summary.discount ? expect(page.getByTestId('discount')).toHaveText(summary.discount) : expect(page.getByTestId('discount')).toHaveCount(0),
      )
      .and(`the total is ${summary.total}`, ({ page }) => expect(page.getByTestId('total')).toHaveText(summary.total)),
  )
