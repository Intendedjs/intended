import { intent, expect as check } from 'intended'
import { browser, expect, type Page } from '@intendedjs/playwright'
import { cases } from './cases.ts'
import { server } from './server.ts'

async function click(page: Page) {
  await page.getByRole('button', { name: 'Trigger' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-done', 'yes')
}

for (const { title, file, options } of cases) {
  intent(title, { tags: ['e2e'] })
    .given(server)
    .and(browser(options))
    .when('opening the page', ({ page, server }) => page.goto(`${server.url}/${file}`))
    .when('clicking', ({ page }) => click(page))
    .then('the page is still usable', ({ page }) => expect(page.getByRole('button', { name: 'Trigger' })).toBeVisible())
}

intent('a failed then drains page errors', { tags: ['e2e'] })
  .given(server)
  .and(browser())
  .when('opening the page', ({ page, server }) => page.goto(`${server.url}/console.html`))
  .then('failing assertion', async ({ page }) => {
    await click(page)
    check(1).toBe(2)
  })
  .and('the next step passes', () => {})

intent('allowed problems stay in evidence', { tags: ['e2e'] })
  .given(server)
  .and(browser({ allow: ['own bug'] }))
  .when('opening the page', ({ page, server }) => page.goto(`${server.url}/console.html`))
  .when('clicking', ({ page }) => click(page))
  .then('a deliberate failure', () => { throw new Error('deliberate failure') })

intent('a first navigation 500 fails', { tags: ['e2e'] })
  .given(server)
  .and(browser())
  .when('opening the page', ({ page, server }) => page.goto(`${server.url}/api/500`))
  .then('blocked', () => {})

intent('one step visits several pages', { tags: ['e2e'] })
  .given(server)
  .and(browser())
  .when('visiting pages', async ({ page, server }) => {
    await page.goto(`${server.url}/console.html?first`)
    await click(page)
    await page.goto(`${server.url}/console.html?second`)
  })
  .then('blocked', () => {})
