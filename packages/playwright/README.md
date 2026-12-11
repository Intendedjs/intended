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
