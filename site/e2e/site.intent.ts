import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { defineEnvironment, intent, feature } from 'intended'
import { browser, expect } from '@intendedjs/playwright'
import { serveSite } from '../serve.ts'

const servers = new Map<string, Server>()

/** The static site, one server per worker. */
const site = defineEnvironment('site', {
  scope: 'worker',
  async setup() {
    const server = serveSite()
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    servers.set(url, server)
    return { url }
  },
  teardown: ({ url }) => new Promise<void>((r) => servers.get(url)!.close(() => r())),
})

const e2e = { tags: ['e2e'] }

feature('Landing page', () => {
  intent('the hero states the pitch and the install command', e2e)
    .given(site)
    .and(browser())
    .when('a visitor opens the site', ({ page, site }) => page.goto(site.url))
    .then('the title is set', ({ page }) => expect(page).toHaveTitle('Intended: given/when/then tests with typed context'))
    .and('there is one h1', ({ page }) => expect(page.getByRole('heading', { level: 1 })).toHaveText('Tests that say what you intended.'))
    .and('the install command is shown', ({ page }) => expect(page.locator('#install-cmd')).toHaveText('npm i -D intended'))

  intent('section links scroll to their sections', e2e)
    .given(site)
    .and(browser())
    .when('a visitor clicks Agents', async ({ page, site }) => {
      await page.goto(site.url)
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Agents' }).click()
    })
    .then('the URL has the anchor', ({ page }) => expect(page).toHaveURL(/#agents$/))
    .and('the section heading is in view', ({ page }) => expect(page.getByRole('heading', { name: 'Built for agents' })).toBeInViewport())

  intent('the copy button copies the install command', e2e)
    .given(site)
    .and(browser({ permissions: ['clipboard-read', 'clipboard-write'] }))
    .when('a visitor clicks Copy', async ({ page, site }) => {
      await page.goto(site.url)
      await page.getByRole('button', { name: 'Copy' }).click()
    })
    .then('the button confirms', ({ page }) => expect(page.getByRole('button', { name: 'Copied' })).toBeVisible())
    .and('the clipboard holds the command', async ({ page }) => expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npm i -D intended'))

  intent('dark mode and color-safe colors switch, persist, and still fit', e2e)
    .given(site)
    .and(browser({ colorScheme: 'light', viewport: { width: 1280, height: 800 } }))
    .when('a visitor turns both options on', async ({ page, site }) => {
      await page.goto(site.url)
      await page.getByRole('button', { name: 'Dark' }).click()
      await page.getByRole('button', { name: 'Color-safe' }).click()
    })
    .then('the page is dark and passes are blue', async ({ page }) => {
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect(page.locator('html')).toHaveAttribute('data-safe', 'on')
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(28, 25, 23)')
      await expect(page.locator('pre .p').first()).toHaveCSS('color', 'rgb(86, 180, 233)')
      await expect(page.locator('pre .f').first()).toHaveCSS('color', 'rgb(230, 159, 0)')
    })
    .and('nothing scrolls sideways on desktop or phone', async ({ page }) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280)
      await page.setViewportSize({ width: 375, height: 740 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    })
    .and('the choice survives a reload', async ({ page }) => {
      await page.reload()
      await expect(page.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('button', { name: 'Color-safe' })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('pre .p').first()).toHaveCSS('color', 'rgb(86, 180, 233)')
    })
    .and('turning them off restores the light palette', async ({ page }) => {
      await page.getByRole('button', { name: 'Dark' }).click()
      await page.getByRole('button', { name: 'Color-safe' }).click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
      await expect(page.locator('html')).not.toHaveAttribute('data-safe')
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 250, 249)')
      await expect(page.locator('pre .p').first()).toHaveCSS('color', 'rgb(74, 222, 128)')
      await expect(page.locator('pre .f').first()).toHaveCSS('color', 'rgb(248, 113, 113)')
    })

  intent('the page loads without console errors and every section has a heading', e2e)
    .given(site)
    .and(browser())
    .when('loading the page while listening to the console', async ({ page, site }) => {
      const errors: string[] = []
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(site.url)
      return { errors }
    })
    .then('no errors', ({ errors }) => expect(errors).toEqual([]))
    .and('four labelled sections', ({ page }) => expect(page.getByRole('region')).toHaveCount(4))

  intent('a missing page is a 404 and the server stays inside its folder', e2e)
    .given(site)
    .when('requesting a missing page and a path traversal', async ({ site }) => ({
      missing: (await fetch(`${site.url}nope.html`)).status,
      traversal: (await fetch(`${site.url}..%2F..%2Fpackage.json`)).status,
    }))
    .then('404 for missing', ({ missing }) => expect(missing).toBe(404))
    .and('no file outside public/', ({ traversal }) => expect([403, 404]).toContain(traversal))
})

feature('Responsive layout', () => {
  for (const { device, width, height } of [
    { device: 'phone', width: 375, height: 740 },
    { device: 'tablet', width: 768, height: 1024 },
    { device: 'desktop', width: 1280, height: 800 },
  ]) {
    intent(`the ${device} layout does not overflow`, e2e)
      .given(site)
      .and(browser({ viewport: { width: width, height: height } }))
      .when('the page loads', ({ page, site }) => page.goto(site.url))
      .then('nothing scrolls sideways', async ({ page }) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width))
      .and('the hero lines up with the section headings', async ({ page }) => {
        const hero = await page.getByRole('heading', { level: 1 }).boundingBox()
        const section = await page.getByRole('heading', { name: 'Quickstart' }).boundingBox()
        expect(Math.round(hero!.x)).toBe(Math.round(section!.x))
        expect(hero!.x).toBeGreaterThanOrEqual(16)
      })
      .and('code inside dark panels has no light background', async ({ page }) =>
        expect(await page.locator('pre code').first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)'),
      )
      .and('code samples fit their panels on wide screens', async ({ page }) => {
        if (width < 1024) return // phones scroll code horizontally by design
        for (const pre of await page.locator('pre').all()) expect(await pre.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      })
      .and('the install command fits', async ({ page }) => {
        const box = await page.locator('.install').boundingBox()
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      })
  }
})
