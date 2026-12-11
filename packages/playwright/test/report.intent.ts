import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { defineEnvironment, intent, feature, expect as check } from 'intended'
import { browser, expect } from '@intendedjs/playwright'
import { cli, copyFixture, removeDir } from '../../intended/test/helpers.ts'

const FIXTURE = fileURLToPath(new URL('./fixtures/report/', import.meta.url))

/** One generated report per worker: a run with a failure, a flaky retry, a skip, a todo and a screenshot. */
const report = defineEnvironment('report', {
  scope: 'worker',
  async setup() {
    const dir = copyFixture()
    cpSync(FIXTURE, dir, { recursive: true })
    const run = await cli(dir, ['--reporter', 'html', '--retries', '1'])
    return { dir, url: pathToFileURL(join(dir, '.intended/report/index.html')).href, stdout: run.stdout }
  },
  teardown: ({ dir }) => removeDir(dir),
})

const e2e = { tags: ['e2e'] }
const intents = (page: import('@intendedjs/playwright').Page) => page.locator('details.intent:not([hidden])')

feature('HTML report', () => {
  intent('the report summarizes the run and opens failures', e2e)
    .given(report)
    .and(browser())
    .when('opening it', async ({ page, report }) => {
      const dialogs: string[] = []
      page.on('dialog', (d) => {
        dialogs.push(d.message())
        void d.dismiss()
      })
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
      await page.goto(report.url)
      return { dialogs, errors }
    })
    .then('the CLI printed where it is', ({ report }) => check(report.stdout).toContain('html report: '))
    .and('the title and badge say it failed', async ({ page }) => {
      await expect(page).toHaveTitle('✗ Intended report: 1 failed')
      await expect(page.locator('.badge')).toHaveText('✗ Failed')
    })
    .and('there is a filter per status with counts', async ({ page }) =>
      expect(page.getByRole('group', { name: 'Filter by status' }).getByRole('button')).toHaveText(['All 5', 'Failed 1', 'Flaky 1', 'Passed 1', 'Skipped 1', 'Todo 1']),
    )
    .and('failures and flaky intents are open, the rest collapsed', async ({ page }) => {
      await expect(page.locator('details.intent[open]')).toHaveCount(2)
      await expect(page.locator('details.i-failed')).toHaveAttribute('open', '')
    })
    .and('user text is escaped, never executed', async ({ page, dialogs }) => {
      await expect(page.getByText('applying SAVE5 <script>alert(1)</script>')).toBeVisible()
      check(dialogs).toEqual([])
    })
    .and('no console errors', ({ errors }) => check(errors).toEqual([]))

  intent('a failure shows the step, the diff, the output, the screenshot and a rerun command', e2e)
    .given(report)
    .and(browser({ permissions: ['clipboard-read', 'clipboard-write'] }))
    .when('opening the failed intent', async ({ page, report }) => {
      await page.goto(report.url)
      return { failed: page.locator('details.i-failed') }
    })
    .then('the failing steps are marked and the rest passed', async ({ failed }) => {
      await expect(failed.locator('.step.s-failed .step-title')).toHaveText(['the receipt shows the discount', 'the total is $45'])
      await expect(failed.locator('.step.s-passed')).toHaveCount(2)
    })
    .and('the diff has a legend and colored lines', async ({ failed }) => {
      await expect(failed.locator('.legend')).toHaveText('- expected + received')
      await expect(failed.locator('pre.diff .del')).toHaveCount(4)
      await expect(failed.locator('pre.diff .ins')).toHaveCount(3)
    })
    .and('simple mismatches show expected and received', async ({ failed }) =>
      expect(failed.locator('.error dl.values')).toHaveText('Expected45Received50'),
    )
    .and('output is from the final attempt only', async ({ failed }) => expect(failed.locator('h4:text-is("Output") + pre')).toHaveText('applying code SAVE5'))
    .and('metrics show escaped names and the final attempt values', async ({ failed }) => {
      await expect(failed.locator('dl.metrics dt')).toHaveText(['durationMs<&"', 'resource'.repeat(40)])
      await expect(failed.locator('dl.metrics dd')).toHaveText(['25', '1'])
    })
    .and('the screenshot was copied next to the report and loads', async ({ failed }) =>
      check(await failed.getByRole('img', { name: 'screenshot' }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320),
    )
    .and('the rerun command copies', async ({ failed, page }) => {
      await failed.getByRole('button', { name: 'Copy' }).click()
      check(await page.evaluate(() => navigator.clipboard.readText())).toBe("intended run --id 'checkout.intent.ts::Checkout > a discount code lowers the total'")
    })

  intent('filters and search narrow the list', e2e)
    .given(report)
    .and(browser())
    .when('opening it', ({ page, report }) => page.goto(report.url))
    .then('Failed shows only the failure', async ({ page }) => {
      await page.getByRole('button', { name: /^Failed/ }).click()
      await expect(intents(page)).toHaveCount(1)
      await expect(page.getByRole('button', { name: /^Failed/ })).toHaveAttribute('aria-pressed', 'true')
    })
    .and('Flaky shows the retried payment and its final attempt', async ({ page }) => {
      await page.getByRole('button', { name: /^Flaky/ }).click()
      await expect(intents(page).locator('.status-label')).toHaveText(['flaky, attempt 2'])
    })
    .and('search matches step text across statuses', async ({ page }) => {
      await page.getByRole('button', { name: /^All/ }).click()
      await page.getByRole('searchbox', { name: 'Search intents' }).fill('cart with')
      await expect(intents(page).locator('.title')).toHaveText(['Checkout › a pro user gets 10% off', 'Checkout › a discount code lowers the total'])
    })
    .and('an empty result says so', async ({ page }) => {
      await page.getByRole('searchbox', { name: 'Search intents' }).fill('nothing like this')
      await expect(page.getByText('No intents match.')).toBeVisible()
      await expect(page.locator('section.file')).toBeHidden()
    })
    .and('a collapsed intent opens from the keyboard', async ({ page }) => {
      await page.getByRole('searchbox', { name: 'Search intents' }).fill('')
      const passed = page.locator('details.i-passed')
      await passed.locator('summary').focus()
      await page.keyboard.press('Enter')
      await expect(passed.locator('.step')).toHaveCount(3)
    })

  for (const { scheme, width } of [
    { scheme: 'light', width: 1280 },
    { scheme: 'dark', width: 1280 },
    { scheme: 'dark', width: 375 },
  ] as const) {
    intent(`the ${scheme} layout at ${width} px fits and stays legible`, e2e)
      .given(report)
      .and(browser({ viewport: { width, height: 900 }, colorScheme: scheme }))
      .when('opening it', ({ page, report }) => page.goto(report.url))
      .then('nothing scrolls sideways', async ({ page }) =>
        check(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width),
      )
      .and('the Copy button text has at least 4.5:1 contrast', async ({ page }) => {
        const ratio = await page.locator('.copy').first().evaluate((el) => {
          const rgb = (c: string) => c.match(/\d+/g)!.slice(0, 3).map(Number)
          const lum = ([r, g, b]: number[]) => {
            const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
            return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!)
          }
          const s = getComputedStyle(el)
          const [a, b] = [lum(rgb(s.color)), lum(rgb(s.backgroundColor))].sort((x, y) => y - x)
          return (a! + 0.05) / (b! + 0.05)
        })
        check(ratio).toBeGreaterThanOrEqual(4.5)
      })
  }
})
