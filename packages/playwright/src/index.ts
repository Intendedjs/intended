import { writeFileSync } from 'node:fs'
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type LaunchOptions, type Page } from '@playwright/test'
import { artifactPath, defineEnvironment, registerInternalDir, step, type Status, type Step, type Tools } from 'intended'

export { expect } from '@playwright/test'
export type { Page, BrowserContext, Browser, Locator } from '@playwright/test'

registerInternalDir(import.meta.url)

const FAILING = new Set<Status>(['failed', 'timeout', 'crashed'])

const launchOptions: LaunchOptions = {
  headless: !process.env.HEADED,
  ...(process.env.SLOWMO ? { slowMo: Number(process.env.SLOWMO) } : {}),
}

/** One Chromium per worker, launched on first use and closed when the worker shuts down. */
export const browserInstance = defineEnvironment('browserInstance', {
  scope: 'worker',
  setup: () => chromium.launch(launchOptions),
  teardown: (b: Browser) => b.close(),
})

export type BrowserOptions = BrowserContextOptions & {
  /** Record a Playwright trace (kept only on failure). Default true. */
  trace?: boolean
}

type BrowserCtx = { page: Page; context: BrowserContext }

/**
 * A fresh, isolated browser context and page for this intent: `{ page, context }`.
 * On failure it keeps a trace, a screenshot and an accessibility snapshot, attached to the result.
 */
export function browser(options: BrowserOptions = {}): Step<{}, Promise<BrowserCtx>> {
  const { trace = true, ...contextOptions } = options
  return step('a fresh browser page', async (_ctx: {}, t: Tools) => {
    const { browserInstance: b } = await browserInstance.run({}, t)
    const context = await b.newContext(contextOptions)
    if (trace) await context.tracing.start({ screenshots: true, snapshots: true, sources: true })
    const page = await context.newPage()
    const consoleErrors: string[] = []
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))
    page.on('pageerror', (e) => consoleErrors.push(e.message))
    t.cleanup(async ({ status }) => {
      try {
        if (FAILING.has(status)) await keepEvidence(t, page, context, trace, consoleErrors)
        else if (trace) await context.tracing.stop()
      } finally {
        await context.close()
      }
    })
    return { page, context }
  })
}

async function keepEvidence(t: Tools, page: Page, context: BrowserContext, trace: boolean, consoleErrors: string[]) {
  const attach = async (name: string, file: string, write: (path: string) => Promise<unknown>, contentType: string) => {
    const path = artifactPath(t, file)
    try {
      await write(path)
      t.attach(name, path, contentType)
    } catch {
      // The page may be gone (crash, closed context); keep whatever evidence we can.
    }
  }
  await attach('aria-snapshot', 'aria-snapshot.yml', async (p) => writeFileSync(p, `# ${page.url()}\n${await page.locator('body').ariaSnapshot({ timeout: 2_000 })}\n`), 'text/yaml')
  await attach('screenshot', 'screenshot.png', (p) => page.screenshot({ path: p, timeout: 2_000 }), 'image/png')
  if (consoleErrors.length) await attach('console-errors', 'console-errors.txt', async (p) => writeFileSync(p, consoleErrors.join('\n') + '\n'), 'text/plain')
  if (trace) await attach('trace', 'trace.zip', (p) => context.tracing.stop({ path: p }), 'application/zip')
}

const sessions = new Map<string, Awaited<ReturnType<BrowserContext['storageState']>>>()

/**
 * A logged-in session, cached per worker by `key`. The first intent for a key runs `login`;
 * later intents on the same worker reuse its cookies and storage instead of logging in again.
 */
export function session<In extends BrowserCtx>(
  key: (ctx: In) => string,
  login: (ctx: In, t: Tools) => Promise<unknown>,
  title = 'a logged-in session',
): Step<In, Promise<void>> {
  return step(title, async (ctx: In, t: Tools) => {
    const k = key(ctx)
    const cached = sessions.get(k)
    if (cached) {
      await ctx.context.addCookies(cached.cookies)
      return
    }
    await login(ctx, t)
    sessions.set(k, await ctx.context.storageState())
  })
}
