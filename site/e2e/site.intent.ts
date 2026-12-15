import { intent, feature } from 'intended'
import { browser, expect } from '@intendedjs/playwright'
import { site } from './support.ts'

const e2e = { tags: ['e2e'] }

/** Every page in the build, from the sitemap. */
async function allPages(url: string): Promise<string[]> {
  const xml = await (await fetch(`${url}sitemap-0.xml`)).text()
  return [...xml.matchAll(/<loc>https:\/\/intendedjs\.com(\/[^<]*)<\/loc>/g)].map((m) => m[1]!)
}

feature('Home page', () => {
  intent('the hero states the pitch and leads to the guide', e2e)
    .given(site)
    .and(browser())
    .when('a visitor opens the site and clicks Get started', async ({ page, site }) => {
      await page.goto(site.url)
      const before = { title: await page.title(), h1: await page.getByRole('heading', { level: 1 }).innerText() }
      await page.getByRole('link', { name: 'Get started' }).click()
      return before
    })
    .then('the title is set', ({ title }) => expect(title).toBe('TypeScript Testing Framework | Intended'))
    .and('there is one h1 with the pitch', ({ h1 }) => expect(h1).toBe('Tests that say what you intended.'))
    .and('Get started opens the tutorial', async ({ page }) => {
      await expect(page).toHaveURL(/\/getting-started\/$/)
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Write your first intent')
    })

  intent('the install tabs switch package managers and copy the command', e2e)
    .given(site)
    .and(browser({ permissions: ['clipboard-read', 'clipboard-write'] }))
    .when('a visitor picks pnpm and copies', async ({ page, site }) => {
      await page.goto(site.url)
      await page.getByRole('tab', { name: 'pnpm' }).click()
      const panel = page.getByRole('tabpanel')
      await panel.hover()
      await panel.getByRole('button', { name: 'Copy to clipboard' }).click()
      return { panel }
    })
    .then('the pnpm command shows', ({ panel }) => expect(panel).toContainText('pnpm add -D intended'))
    .and('the clipboard holds it', async ({ page }) => expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('pnpm add -D intended'))
    .and('the choice holds on the next visit', async ({ page }) => {
      await page.reload()
      await expect(page.getByRole('tab', { name: 'pnpm' })).toHaveAttribute('aria-selected', 'true')
    })
})

feature('Docs', () => {
  intent('the sidebar opens a guide, and its contents list jumps to a section', e2e)
    .given(site)
    .and(browser({ viewport: { width: 1280, height: 800 } }))
    .when('a reader opens CLI from the sidebar and picks Exit codes', async ({ page, site }) => {
      await page.goto(`${site.url}getting-started/`)
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'CLI', exact: true }).click()
      await page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Exit codes' }).click()
    })
    .then('the CLI page opens, marked current in the sidebar', async ({ page }) => {
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('CLI')
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'CLI', exact: true })).toHaveAttribute('aria-current', 'page')
    })
    .and('the section is in view', async ({ page }) => {
      await expect(page).toHaveURL(/#exit-codes$/)
      await expect(page.getByRole('heading', { name: 'Exit codes' })).toBeInViewport()
    })
    .and('the page links to its source for edits', ({ page }) =>
      expect(page.getByRole('link', { name: 'Edit page' })).toHaveAttribute('href', 'https://github.com/intendedjs/intended/edit/main/docs/cli.md'),
    )

  intent('every page loads without console errors, and every link on it resolves', { ...e2e, timeout: 60_000 })
    .given(site)
    .and(browser())
    .when('visiting each page in the sitemap', async ({ page, site }) => {
      const pages = await allPages(site.url)
      const errors: string[] = []
      const links = new Set<string>()
      page.on('console', (m) => m.type() === 'error' && errors.push(`${page.url()}: ${m.text()}`))
      page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`))
      for (const path of pages) {
        await page.goto(site.url + path.slice(1), { waitUntil: 'load' })
        for (const href of await page.locator('a[href^="/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!))) links.add(href.split('#')[0]!)
      }
      const broken: string[] = []
      for (const href of links) if ((await fetch(site.url + href.slice(1))).status !== 200) broken.push(href)
      return { pages, errors, broken }
    })
    .then('every guide is built', ({ pages }) => expect(pages).toEqual(expect.arrayContaining(['/', '/why-intended/', '/getting-started/', '/writing-intents/', '/assertions/', '/configuration/', '/cli/', '/agents/', '/vscode/', '/jetbrains/', '/migrating/', '/shop-example/', '/architecture/', '/decisions/'])))
    .and('no page logs an error', ({ errors }) => expect(errors).toEqual([]))
    .and('no link is broken', ({ broken }) => expect(broken).toEqual([]))

  intent('search finds a guide by a word in it', e2e)
    .given(site)
    .and(browser())
    .when('a reader searches for "snapshot"', async ({ page, site }) => {
      await page.goto(site.url)
      await page.getByRole('button', { name: 'Search' }).first().click()
      await page.getByRole('dialog').getByRole('textbox', { name: 'Search' }).fill('snapshot')
    })
    .then('the assertions guide is a result', ({ page }) => expect(page.getByRole('dialog').getByRole('link', { name: 'Assertions and snapshots' })).toBeVisible())
    .and('choosing it opens the page', async ({ page }) => {
      await page.getByRole('dialog').getByRole('link', { name: 'Assertions and snapshots' }).click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Assertions and snapshots')
    })

  intent('a missing page is the site 404 and the server stays inside its folder', e2e)
    .given(site)
    .when('requesting a missing page and a path traversal', async ({ site }) => {
      const missing = await fetch(`${site.url}nope/`)
      return { missing: missing.status, text: await missing.text(), traversal: (await fetch(`${site.url}..%2F..%2Fpackage.json`)).status }
    })
    .then('404, with the site page', ({ missing, text }) => {
      expect(missing).toBe(404)
      expect(text).toContain('<title>404')
    })
    .and('no file outside dist/', ({ traversal }) => expect([403, 404]).toContain(traversal))
})

feature('Appearance', () => {
  intent('the dark theme switches, holds on other pages, and switches back', e2e)
    .given(site)
    .and(browser({ colorScheme: 'light', viewport: { width: 1280, height: 800 } }))
    .when('a visitor picks Dark', async ({ page, site }) => {
      await page.goto(site.url)
      await page.getByRole('combobox', { name: 'Select theme' }).selectOption('dark')
    })
    .then('the page is dark, with dark-theme pass and fail colors', async ({ page }) => {
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect(page.locator('.terminal .p').first()).toHaveCSS('color', 'rgb(74, 222, 128)')
      await expect(page.locator('.terminal .f').first()).toHaveCSS('color', 'rgb(248, 113, 113)')
    })
    .and('the choice holds on another page', async ({ page, site }) => {
      await page.goto(`${site.url}cli/`)
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    })
    .and('picking Light restores the light colors', async ({ page, site }) => {
      await page.getByRole('combobox', { name: 'Select theme' }).selectOption('light')
      await page.goto(site.url)
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
      await expect(page.locator('.terminal .p').first()).toHaveCSS('color', 'rgb(21, 128, 61)')
      await expect(page.locator('.terminal .f').first()).toHaveCSS('color', 'rgb(185, 28, 28)')
    })

  for (const { device, width, height } of [
    { device: 'phone', width: 375, height: 740 },
    { device: 'tablet', width: 768, height: 1024 },
    { device: 'desktop', width: 1280, height: 800 },
  ]) {
    intent(`the ${device} layout does not overflow`, e2e)
      .given(site)
      .and(browser({ viewport: { width, height } }))
      .when('the home page and a guide load', async ({ page, site }) => {
        const widths: number[] = []
        for (const path of ['', 'writing-intents/', 'cli/']) {
          await page.goto(site.url + path)
          widths.push(await page.evaluate(() => document.documentElement.scrollWidth))
        }
        return { widths }
      })
      .then('nothing scrolls sideways', ({ widths }) => expect(Math.max(...widths)).toBeLessThanOrEqual(width))
      .and('the hero lines up with the section headings', async ({ page, site }) => {
        await page.goto(site.url)
        const hero = await page.getByRole('heading', { level: 1 }).boundingBox()
        const section = await page.getByRole('heading', { name: 'Install' }).boundingBox()
        // Centered on phones, left-aligned with the content from tablets up.
        if (width >= 800) expect(Math.round(hero!.x)).toBe(Math.round(section!.x))
        expect(hero!.x).toBeGreaterThanOrEqual(16)
      })
  }
})

feature('Search metadata', () => {
  intent('every public page is ready for search and sharing', { ...e2e, timeout: 60_000 })
    .given(site)
    .and(browser())
    .when('a crawler reads the sitemap pages', async ({ page, site }) => {
      const descriptions: string[] = []
      for (const path of await allPages(site.url)) {
        await page.goto(site.url + path.slice(1))
        await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://intendedjs.com${path}`)
        await expect(page.locator('meta[name="robots"][content="noindex"]')).toHaveCount(0)
        const description = await page.locator('meta[name="description"]').getAttribute('content')
        expect(description!.length).toBeGreaterThan(80)
        expect(description!.length).toBeLessThanOrEqual(170)
        descriptions.push(description!)
        await expect(page.locator('meta[property="og:description"]')).toHaveAttribute('content', description!)
        await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', 'https://intendedjs.com/social.png')
        await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute('content', 'https://intendedjs.com/social.png')
        const schema = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent())!)
        expect(schema['@context']).toBe('https://schema.org')
        expect(schema['@graph'].map((item: { '@type': string }) => item['@type'])).toEqual(['WebSite', 'SoftwareSourceCode', 'WebPage'])
        expect(schema['@graph'][2].url).toBe(`https://intendedjs.com${path}`)
      }
      return { descriptions }
    })
    .then('each page has its own description', ({ descriptions }) => expect(new Set(descriptions).size).toBe(descriptions.length))

  intent('crawler policy and social image are publicly served', e2e)
    .given(site)
    .when('requesting the crawler policy, image, and missing page', async ({ site }) => {
      const robots = await fetch(`${site.url}robots.txt`, { headers: { 'User-Agent': 'OAI-SearchBot' } })
      expect(robots.status).toBe(200)
      expect(robots.headers.get('content-type')).toContain('text/plain')
      expect(await robots.text()).toBe('User-agent: *\nAllow: /\n\nSitemap: https://intendedjs.com/sitemap-index.xml\n')
      const image = await fetch(`${site.url}social.png`)
      expect(image.status).toBe(200)
      expect(image.headers.get('content-type')).toBe('image/png')
      const bytes = new DataView(await image.arrayBuffer())
      expect(bytes.getUint32(16)).toBe(1200)
      expect(bytes.getUint32(20)).toBe(630)
      return { missing: await (await fetch(`${site.url}missing-search-page/`)).text() }
    })
    .then('the missing page is excluded from indexing', ({ missing }) => expect(missing).toContain('name="robots" content="noindex"'))
})
