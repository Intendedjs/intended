# Always-on Browser Checks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `@intendedjs/playwright` fails the browser intent step during which the page had a clear bug (page exception, console error, 5xx, broken own-origin image), via a new core hook `t.afterStep`.

**Architecture:** The core runner gains `t.afterStep(check)`, run at every step boundary inside the step's deadline; a throw fails a passed step through the existing step error path. `browser()` registers one such check that drains a buffer of page problems classified by a pure function in a new `checks.ts`.

**Tech Stack:** TypeScript on Node 22 type stripping, Playwright (Chromium), Intended's own `*.intent.ts` tests.

**Spec:** `docs/superpowers/specs/2026-12-15-browser-checks-design.md`

## Global Constraints

- Never use the em dash character.
- Never run Prettier or any formatter. Match the existing style: no semicolons, single quotes, long lines are fine.
- Never edit CHANGELOG files by hand. Do not bump package versions (that happens at release time).
- No change to the RunEvent schema (`packages/intended/src/events.ts` types and `schema` tests stay as they are).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; nothing else as co-author.
- Work on branch `browser-checks`.

## Review Focus

1. A page that starts at `about:blank`, then `page.goto(url)` gets a 500: must fail (navigation counts as own origin).
2. `file://` pages (the HTML report test opens `file:` URLs, origin `"null"`): a `file:` request from a `file:` page is own origin.
3. Chromium's "Failed to load resource: the server responded with a status of 404" console error must not fail an intent by default (favicon case).
4. A `then` step that fails while the page also logged an error: the next passing step must not be blamed.
5. Existing browser suites (site, shop, playwright report, vscode) keep passing; a real bug they reveal is fixed, known noise is put in `allow` with a comment saying why.

---

### Task 1: Core `t.afterStep`

**Files:**
- Modify: `packages/intended/src/dsl.ts` (the `Tools` interface)
- Modify: `packages/intended/src/execute.ts` (the step loop near line 144 and `runStep` near line 250, plus the `tools` object near line 116)
- Create: `packages/intended/test/fixtures/after-step/after-step.intent.ts`
- Create: `packages/intended/test/after-step.intent.ts`
- Modify: `docs/writing-intents.md` (where `t.cleanup` is documented)

**Interfaces:**
- Produces, on `Tools`:
  ```ts
  /**
   * Run `check` after each later step of this intent that ran. If the step passed and `check` throws, the step fails with
   * the error, exactly as if the step itself had thrown. Checks run in registration order and are dropped when the attempt ends.
   */
  afterStep(check: (step: { readonly index: number; readonly kind: StepKind; readonly title: string; readonly status: Status }) => unknown): void
  ```
  (`StepKind`, `Status` from `events.ts`.)

Semantics, from the spec: a check registered during step N first runs after N+1; it runs after passed (including a `catching` step whose expected throw happened), failed and timed-out steps, never after skipped or blocked ones; a throw changes only a passed step; after a passed step the first throwing check decides the error and later checks for that step do not run; checks are awaited and share the step's deadline, so they must run before `runStep` clears its step timer (for example by passing `runStep` a callback that runs the checks inside its `try`); checks are per attempt.

- [ ] **Step 1: Write the fixture** `test/fixtures/after-step/after-step.intent.ts` with one intent per case, using a module-level array to record calls into `console.log` lines (the run's logs are readable with `logsOf` from `test/helpers.ts`):
  - `'runs after later steps only'`: a `given` registers a check that logs `check:<index>:<status>`; then a `when` and a `then` that pass.
  - `'a throwing check fails a passed when and blocks the rest'`: check throws `new Error('page broke')`; steps given/when/then.
  - `'a throwing check after a then is soft'`: check throws only after the first `then`; two `then` steps.
  - `'a check after a failed step is ignored'`: a `then` that fails with `expected 1 to be 2`, check throws; the step keeps its own error.
  - `'async checks are awaited'`: check awaits 20 ms then throws.
  - `'checks share the step timeout'`: a `when` with `{ timeout: 100 }` whose check waits 500 ms.
  - `'checks reset between attempts'`: `t.retries(1)`; on attempt 1 the `given` registers a check and the `then` fails; log the number of check calls per attempt.
- [ ] **Step 2: Write the failing test** `test/after-step.intent.ts`, modeled on `test/execution.intent.ts` (`fixtureRun('afterStep', 'after-step')`, `stepsOf`, `finalEnd`, `logsOf`). Assertions:
  - runs after later steps only: logs are `['check:1:passed', 'check:2:passed']`
  - passed when + throwing check: step statuses `['passed', 'failed', 'blocked']`, step 1 error message `'page broke'`
  - then is soft: statuses `['passed', 'failed', 'passed']` for given + two thens where the check throws only after the first then
  - failed step: its error message is `'expected 1 to be 2'`, not `'page broke'`
  - async: the step fails with the async check's message
  - timeout: the `when` step status is `'timeout'`
  - attempts: attempt 2 logs 0 calls from attempt 1's check
- [ ] **Step 3: Run it to see it fail.** `pnpm --filter intended exec intended test/after-step.intent.ts`. Expected: fails (`t.afterStep is not a function`, or type error).
- [ ] **Step 4: Implement** `afterStep` in `dsl.ts` and `execute.ts`.
- [ ] **Step 5: Run it to see it pass**, then the whole package: `pnpm --filter intended test` and `pnpm typecheck`. Expected: all pass.
- [ ] **Step 6: Document** `t.afterStep` next to `t.cleanup` in `docs/writing-intents.md`: two sentences and a 5-line example.
- [ ] **Step 7: Commit** `feat(intended): t.afterStep runs a check at each later step boundary`.

### Task 2: Page checks in `@intendedjs/playwright`

**Files:**
- Create: `packages/playwright/src/checks.ts`
- Modify: `packages/playwright/src/index.ts` (`BrowserOptions`, `browser()`, `keepEvidence`)
- Create: `packages/playwright/test/checks.intent.ts` (pure classification tests, no tag)
- Create: `packages/playwright/test/page-checks.intent.ts` (browser tests, tag `e2e`)
- Create: `packages/playwright/test/fixtures/page-checks/` (static pages, see Step 5)
- Modify: `packages/playwright/README.md`
- Modify: `packages/playwright/package.json` peer range only if typecheck needs it (it should not inside the workspace)

**Interfaces:**
- Consumes: `t.afterStep` from Task 1.
- Produces in `checks.ts`:
  ```ts
  export type ChecksOption = boolean | { status4xx?: boolean; thirdParty?: boolean }
  export type Problem =
    | { kind: 'console'; text: string; source?: string }
    | { kind: 'exception'; message: string; source?: string }
    | { kind: 'response'; method: string; url: string; status: number; image: boolean; navigation: boolean }
    | { kind: 'requestfailed'; method: string; url: string; failure: string; image: boolean; navigation: boolean }
  /** The line shown in the failure message, or null when the problem does not fail the step under these options. */
  export function judge(problem: Problem, pageUrl: string, checks: ChecksOption, allow: Array<string | RegExp>): string | null
  export function sameOrigin(a: string, b: string): boolean
  ```
- Produces in `index.ts`: `BrowserOptions` gains `checks?: ChecksOption` and `allow?: Array<string | RegExp>` (doc comments copied from the spec).

Rules for `judge`, from the spec: own origin = `sameOrigin(url, pageUrl)`, where two `file:` URLs are the same origin and `about:blank` matches nothing; main-frame navigations are always own origin; console errors and exceptions use `source` (console `location().url`, or the script URL in the exception's top stack frame) and count as own when `source` is missing or empty; Chromium's `Failed to load resource:` console messages always return null (network rules decide); `allow` matches console text, exception message or request URL (string: `includes`, RegExp: `test`); `checks: false` returns null for everything. Failure lines: `console error: <text>`, `exception: <message>`, `<status> <method> <url>`, `broken image: <url> (<status or failure>)`, `failed request: <method> <url> (<failure>)` (the last only with `thirdParty` or for own-origin images/navigations).

- [ ] **Step 1: Write the failing pure tests** `test/checks.intent.ts`, one intent per row of the spec's defaults table and opt-ins, using a page URL `http://127.0.0.1:4000/cart` and a third-party origin `http://localhost:4000`. Must include: own 500 fails with `'500 POST http://127.0.0.1:4000/api/orders'`; own 404 non-image ignored, fails with `status4xx`; own 404 image fails as `'broken image: http://127.0.0.1:4000/logo.png (404)'`; third-party 500 ignored, fails with `thirdParty`; navigation 500 from `about:blank` fails; `file:` page loading a `file:` image that 404s fails; `Failed to load resource: the server responded with a status of 404 (Not Found)` console text ignored; third-party console error ignored by default; console error with no source fails; `allow: ['ResizeObserver']` and `allow: [/favicon/]` suppress; `checks: false` suppresses everything.
- [ ] **Step 2: Run them to see them fail.** `pnpm --filter @intendedjs/playwright exec intended test/checks.intent.ts`. Expected: fails (module not found).
- [ ] **Step 3: Implement `checks.ts`.**
- [ ] **Step 4: Run them to see them pass.** Same command. Expected: all pass.
- [ ] **Step 5: Write the failing browser tests** `test/page-checks.intent.ts` (`{ tags: ['e2e'] }`). Serve `test/fixtures/page-checks/` from a `node:http` server on `127.0.0.1` with a random port (a worker-scoped `defineEnvironment`), plus routes `/api/500` (500) and `/missing.png` (404); a third-party request goes to the same server through `localhost`, which is a different origin. Fixture pages: `throws.html` (button click throws), `console.html` (logs `console.error('own bug')` on click), `server-error.html` (click fetches `/api/500`), `broken-image.html` (click inserts `<img src="/missing.png">`), `third-party.html` (click fetches `http://localhost:<port>/api/500` and inserts a third-party broken image), `favicon.html` (links a missing favicon, no other problem). Each intent: `.given(server).and(browser(opts)).when('opening the page', goto).when('clicking', click).then(...)`, run through the CLI on a fixture copy the way `test/report.intent.ts` does, asserting on events: the failing step is `'clicking'` (not `'opening the page'`) with the expected message lines; `checks: false` passes; `allow` passes; `favicon.html` passes; `third-party.html` passes by default and fails with `thirdParty: true`; the failure's `console-errors.txt` attachment lists the network problem.
- [ ] **Step 6: Run them to see them fail.** `pnpm --filter @intendedjs/playwright exec intended test/page-checks.intent.ts`. Expected: fails (intents pass that should fail).
- [ ] **Step 7: Implement in `index.ts`:** listeners for `console`, `pageerror`, `response`, `requestfailed` push `Problem`s with the page URL at that moment; the `afterStep` check drains the buffer each time, throws `page errors during this step:\n  <line>\n  ...` only when `status === 'passed'` and at least one line is non-null; everything seen (allowed ones marked `(allowed)`) goes to the existing `console-errors.txt` evidence on failure.
- [ ] **Step 8: Run them to see them pass**, then `pnpm --filter @intendedjs/playwright test`, `pnpm --filter @intendedjs/playwright e2e`, `pnpm typecheck`. Expected: all pass.
- [ ] **Step 9: Document** a "Page checks" section in `packages/playwright/README.md`: the defaults table, the three options with one example each, the failure message, and that problems after the last step only appear in evidence.
- [ ] **Step 10: Commit** `feat(playwright): fail the step during which the page had a clear bug`.

### Task 3: Existing browser suites

**Files:**
- Modify only as needed: `site/e2e/*.intent.ts`, `examples/shop/**/*.intent.ts`, `packages/playwright/test/report.intent.ts`, `packages/vscode` e2e files.

- [ ] **Step 1: Run all e2e suites.** `pnpm e2e` from the repo root (needs Chromium installed). Expected: either green, or failures that name page problems.
- [ ] **Step 2: For each failure**, decide: a real bug in the page under test gets fixed in that page; expected noise gets an `allow` entry with a one-line comment saying why. Never `checks: false` for a whole suite.
- [ ] **Step 3: Remove now-redundant hand-written listeners** only where a test collected `pageerror`/console errors solely to assert there were none (for example in `site/e2e/site.intent.ts` and `packages/playwright/test/report.intent.ts`), keeping the assertion's intent covered by the new checks. Leave the broken-link fetch pass in `site.intent.ts` (it checks links, which page checks do not).
- [ ] **Step 4: Run** `pnpm test`, `pnpm typecheck`, `pnpm e2e`. Expected: all pass.
- [ ] **Step 5: Commit** `test: browser suites run under page checks`.
