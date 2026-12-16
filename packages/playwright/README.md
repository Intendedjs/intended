# @intendedjs/playwright

Browser E2E for [Intended](https://intendedjs.com/).

```ts
import { intent } from 'intended'
import { browser, expect } from '@intendedjs/playwright'

intent('the home page loads', { tags: ['e2e'] })
  .given(app)
  .and(browser())
  .when('a visitor opens it', ({ page, app }) => page.goto(app.url))
  .then('there is a heading', ({ page }) => expect(page.getByRole('heading').first()).toBeVisible())
```

- `browser(options?)` gives each intent a fresh context and page, with one Chromium per worker. On every failure it attaches a screenshot, an accessibility snapshot (`aria-snapshot.yml`) and console errors. Traces default to `'on-first-retry'`: only retried attempts record, and only failures keep the trace. Set retries in CI (for example `intended --retries 1`), or use `browser({ trace: 'retain-on-failure' })` to record every attempt and keep failures.
- `session(key, login)` logs in once per key per worker and reuses the cookies after that.
- `expect` is Playwright's own web-first `expect`. `toMatchAriaSnapshot` only works inside Playwright's runner, so compare `locator.ariaSnapshot()` with the core `expect` instead.
- `HEADED=1` shows the browser. `SLOWMO=250` slows it down.

`trace` also accepts `'on'` (record and keep every trace), `'off'` (never record), `true` (the same as `'retain-on-failure'`) and `false` (the same as `'off'`).

## Page checks

`browser()` watches for page problems and fails the step during which they arrived, with no extra assertions:

| Signal | Default | Opt-in |
|---|---|---|
| Uncaught exception from the page's own scripts | fails | |
| Console error from the page's own scripts | fails | |
| 5xx response from the page's own origin | fails | |
| Image request from the page's own origin that fails or gets 4xx/5xx | fails | |
| Other 4xx responses from the page's own origin | ignored | `status4xx: true` |
| Third-party errors, responses and failed requests | ignored | `thirdParty: true` |

Origin is compared with the main page's URL when the request starts. Main-frame navigations count as own origin, including the first navigation from `about:blank`. Two `file:` URLs are also own origin. Console errors use their script location, exceptions use their top stack frame, and an unknown or opaque source (such as `webpack-internal://`) counts as own origin. Browser-generated "Failed to load resource" and CORS console messages are judged by the network rules, so a missing favicon or a blocked third-party request is ignored by default. Requests the browser cancels because the page navigated away (`net::ERR_ABORTED`) never count.

Use `checks: false` to switch the checks off for an intent:

```ts
browser({ checks: false })
```

Use `status4xx` to include other 4xx responses, or `thirdParty` to include problems from other origins. They can be combined:

```ts
browser({ checks: { status4xx: true } })
browser({ checks: { thirdParty: true } })
```

Use `allow` for known noise. A string matches anywhere in console text, an exception message or a request URL; a RegExp matches as written:

```ts
browser({ allow: ['ResizeObserver', /\/known-missing\.png$/] })
```

A failure lists each problem on its own line. Each line names the page with `(on <url>)`, except main-frame navigations and empty or `about:blank` page URLs:

```text
page errors during this step:
  console error: TypeError: total is undefined (on https://shop.test/cart)
  500 POST https://shop.test/api/orders (on https://shop.test/cart)
  broken image: https://shop.test/img/logo.png (404) (on https://shop.test/cart)
```

On failure, `console-errors.txt` includes all collected problems, including network problems and entries marked `(allowed)`. Problems from an already-failed step stay in the evidence and are cleared before the next step. Problems after the last step only appear in evidence when the intent fails; they do not change its result. End with a step that waits for the relevant page activity if you need to check it.
