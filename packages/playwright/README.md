# @intendedjs/playwright

Browser E2E for [Intended](../../README.md).

```ts
import { intent } from 'intended'
import { browser, expect } from '@intendedjs/playwright'

intent('the home page loads', { tags: ['e2e'] })
  .given(app)
  .and(browser())
  .when('a visitor opens it', ({ page, app }) => page.goto(app.url))
  .then('there is a heading', ({ page }) => expect(page.getByRole('heading').first()).toBeVisible())
```

- `browser(options?)` gives each intent a fresh context and page, with one Chromium per worker. On failure it attaches a trace, a screenshot, an accessibility snapshot (`aria-snapshot.yml`) and console errors.
- `session(key, login)` logs in once per key per worker and reuses the cookies after that.
- `expect` is Playwright's own web-first `expect`. `toMatchAriaSnapshot` only works inside Playwright's runner, so compare `locator.ariaSnapshot()` with the core `expect` instead.
- `HEADED=1` shows the browser. `SLOWMO=250` slows it down.
