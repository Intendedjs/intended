import { writeFileSync } from 'node:fs'
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type LaunchOptions, type Page, type Request } from '@playwright/test'
import { artifactPath, defineEnvironment, registerInternalDir, step, type Status, type Step, type Tools } from 'intended'
import { judge, matchesAllow, withPage, type ChecksOption, type Problem } from './checks.ts'
import { tracePolicy, type TraceMode } from './tracing.ts'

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
  /** Default: 'on-first-retry'. true records every attempt and keeps failures; false disables traces. */
  trace?: TraceMode
  /** Default true. false turns the checks off; an object turns on stricter checks. */
  checks?: ChecksOption
  /** Ignore console text, exception messages or request URLs that match. A string matches anywhere; a RegExp as written. */
  allow?: Array<string | RegExp>
}

type BrowserCtx = { page: Page; context: BrowserContext }

/**
 * A fresh, isolated browser context and page for this intent: `{ page, context }`.
 * On failure it keeps a screenshot and an accessibility snapshot, plus a trace when recording.
 */
export function browser(options: BrowserOptions = {}): Step<{}, Promise<BrowserCtx>> {
  const { trace = 'on-first-retry', checks = true, allow = [], ...contextOptions } = options
  return step('a fresh browser page', async (_ctx: {}, t: Tools) => {
    const { browserInstance: b } = await browserInstance.run({}, t)
    const context = await b.newContext(contextOptions)
    const { record } = tracePolicy(trace, t.attempt, false)
    if (record) await context.tracing.start({ screenshots: true, snapshots: true, sources: true })
    const page = await context.newPage()
    const consoleErrors: string[] = []
    const pending: { problem: Problem; pageUrl: string }[] = []
    const requestPages = new WeakMap<Request, string>()
    const collect = (problem: Problem, pageUrl = page.url()) => {
      pending.push({ problem, pageUrl })
      const text = problem.kind === 'console' ? problem.text : problem.kind === 'exception' ? problem.message : problem.url
      const line = judge(problem, pageUrl, { status4xx: true, thirdParty: true }, []) ?? `console error: ${text}`
      consoleErrors.push(withPage(line, problem, pageUrl) + (matchesAllow(text, allow) ? ' (allowed)' : ''))
    }
    const requestInfo = (request: Request) => ({
      method: request.method(),
      url: request.url(),
      image: request.resourceType() === 'image',
      navigation: request.isNavigationRequest() && request.frame() === page.mainFrame(),
    })
    page.on('request', (request) => requestPages.set(request, page.url()))
    page.on('console', (m) => {
      if (m.type() === 'error') collect({ kind: 'console', text: m.text(), source: m.location().url })
    })
    page.on('pageerror', (e) => {
      const frame = e.stack?.split('\n').find((line) => /^\s*at /.test(line))
      const source = frame?.match(/([a-z][a-z\d+.-]*:[^\s]*?):\d+:\d+\)?$/i)?.[1]
      collect({ kind: 'exception', message: e.message, source })
    })
    page.on('response', (response) => {
      if (response.status() < 400) return
      const request = response.request()
      collect({ kind: 'response', ...requestInfo(request), status: response.status() }, requestPages.get(request))
    })
    page.on('requestfailed', (request) => {
      collect({ kind: 'requestfailed', ...requestInfo(request), failure: request.failure()?.errorText ?? 'unknown failure' }, requestPages.get(request))
    })
    t.afterStep(({ status }) => {
      const problems = pending.splice(0)
      if (status !== 'passed') return
      const lines = problems.map(({ problem, pageUrl }) => {
        const line = judge(problem, pageUrl, checks, allow)
        return line === null ? null : withPage(line, problem, pageUrl)
      }).filter((line) => line !== null)
      if (lines.length) throw new Error(`page errors during this step:\n  ${lines.join('\n  ')}`)
    })
    t.cleanup(async ({ status }) => {
      try {
        const failed = FAILING.has(status)
        if (failed) await keepEvidence(t, page, consoleErrors)
        if (tracePolicy(trace, t.attempt, failed).keep) await attach(t, 'trace', 'trace.zip', (p) => context.tracing.stop({ path: p }), 'application/zip')
        else if (record) await context.tracing.stop()
      } finally {
        await context.close()
      }
    })
    return { page, context }
  })
}

async function attach(t: Tools, name: string, file: string, write: (path: string) => Promise<unknown>, contentType: string) {
  const path = artifactPath(t, file)
  try {
    await write(path)
    t.attach(name, path, contentType)
  } catch {
    // The page may be gone (crash, closed context); keep whatever evidence we can.
  }
}

async function keepEvidence(t: Tools, page: Page, consoleErrors: string[]) {
  await attach(t, 'aria-snapshot', 'aria-snapshot.yml', async (p) => writeFileSync(p, `# ${page.url()}\n${await page.locator('body').ariaSnapshot({ timeout: 2_000 })}\n`), 'text/yaml')
  await attach(t, 'screenshot', 'screenshot.png', (p) => page.screenshot({ path: p, timeout: 2_000 }), 'image/png')
  if (consoleErrors.length) await attach(t, 'console-errors', 'console-errors.txt', async (p) => writeFileSync(p, consoleErrors.join('\n') + '\n'), 'text/plain')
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
