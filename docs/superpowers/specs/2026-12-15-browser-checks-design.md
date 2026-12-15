# Always-on browser checks

## Intent

Browser intents check what the author thought to check. Bugs that show up as a page exception, a console error, a server error or a broken image often slip past them, because nobody wrote an assertion for them. Property-based tools such as Bombadil catch these by holding rules that must always be true while a test runs. This borrows that cheapest win: `@intendedjs/playwright` watches every browser intent for clear bugs and fails the step where the page first went wrong, with no extra code from the user.

## Goals

- A browser intent fails when, during one of its steps, the page has:
  - an uncaught page exception
  - a console error
  - a 5xx response
  - a broken image from the page's own origin
- The failure names the step and lists what happened.
- Users can switch the checks off, allow known noise, or opt into stricter checks, per intent.
- Reporters, the VS Code extension, the JetBrains plugin and agents need no changes.

## Non-goals

- Random exploration or action generation (that is Bombadil's job).
- A config-file setting. Per-intent options come first; a global setting can be added later without breaking anything.
- Accessibility or performance rules.

## Anti-goals

- Checks that wait for the network to go quiet, or otherwise slow runs down.
- Flaky failures from noise users cannot control (third-party scripts, a missing favicon) in the default setting.

## Decisions

### Defaults (decided by the user: "clear bugs only")

| Signal | Default | Opt-in |
|---|---|---|
| Uncaught page exception (`pageerror`) from the page's own scripts | fails | |
| Console error (`console`, type `error`) from the page's own scripts | fails | |
| 5xx response from the page's own origin | fails | |
| Image request from the page's own origin that fails or gets 4xx/5xx | fails | |
| Other 4xx responses from the page's own origin | ignored | `status4xx: true` |
| Anything from another origin (responses, failed requests, images) | ignored | `thirdParty: true` |

"The page's own origin" is the origin of the page's main frame URL when the request is made. Responses and failed requests are judged by the request URL's origin. A main-frame navigation (`request.isNavigationRequest()` on the main frame, including redirects) is always own origin: the page starts at `about:blank`, so without this a 500 on the first `page.goto()` would be ignored.

Console errors and page exceptions follow the same origin rule, judged by where they came from: the console message's `location().url`, or the script URL in the exception's top stack frame. A source that cannot be determined counts as own origin. So by default an error thrown by a third-party analytics script does not fail the intent; `thirdParty: true` makes it fail.

Chromium also logs a console error ("Failed to load resource: the server responded with a status of 404") for every failed resource. Those messages must not count as console errors, or the network rules above would be bypassed: network problems are judged only by the network rules. Filter them by their text pattern and resource location, and test that a 404 favicon does not fail an intent by default.

### Approach (decided by the user: a core hook)

Options considered:

1. **A core hook, `t.afterStep(check)` (chosen).** Attribution is exact. The failure flows through the existing step error path, so `given`/`when` failures block the rest and `then` failures stay soft, and no event schema changes. Costs one public method on `Tools`.
2. Check once at intent end from cleanup. No step attribution, and cleanup cannot fail a passed intent today, so the core would change anyway.
3. Abort the running step when an error arrives. Cancels Playwright actions halfway, races the timeout and skip handling that share the abort signal, and cannot express soft `then` failures.

### Core: `t.afterStep`

Added to `Tools` in `packages/intended/src/dsl.ts`:

```ts
/**
 * Run `check` after each later step of this intent that ran. If the step passed and `check` throws, the step fails with
 * the error, exactly as if the step itself had thrown. Checks run in registration order and are dropped when the attempt ends.
 */
afterStep(check: (step: { readonly index: number; readonly kind: StepKind; readonly title: string; readonly status: Status }) => unknown): void
```

Behavior:

- A check registered during step N first runs after step N+1. It never runs after the step that registered it.
- It runs after every step whose function ran: passed (including a `catching` step whose expected throw happened), failed or timed out. It does not run after skipped or blocked steps. Running at every boundary lets a check discard what it collected during a step that already failed, so a problem is never blamed on the next step.
- A throw only changes a step that passed. After a failed or timed-out step, a throw is ignored and the step keeps its own error.
- Async checks are awaited. They share the step's deadline: an explicit per-step `timeout` covers the step function and its checks together, and the intent's timeout and abort signal apply as usual. `runStep` in `execute.ts` clears the step timer before returning today, so the checks must run inside it.
- After a passed step, the first check that throws decides the step's error; later checks for that step do not run.
- The failure is reported through the normal `step:end` error (`toErrorInfo`), so the RunEvent schema does not change.
- Checks are per attempt: a retry starts with none.
- Integration point: the step loop in `packages/intended/src/execute.ts` (the `try` around `runStep`).

### Playwright: `browser()` options

```ts
export type BrowserOptions = BrowserContextOptions & {
  trace?: TraceMode
  /** Default true. false turns the checks off; an object turns on stricter checks. */
  checks?: boolean | { status4xx?: boolean; thirdParty?: boolean }
  /** Ignore console text, exception messages or request URLs that match. A string matches anywhere; a RegExp as written. */
  allow?: Array<string | RegExp>
}
```

`browser()` attaches the page listeners (`console`, `pageerror`, `response`, `requestfailed`) when it creates the page. It collects problems into a buffer and calls `t.afterStep` with a check that empties the buffer at every step boundary and throws if the step passed and the buffer held anything. Each step is judged only on what arrived during it; problems from a step that already failed are dropped from the buffer but kept in the evidence log.

The thrown error's message lists each problem on its own line:

```
page errors during this step:
  console error: TypeError: total is undefined
  500 POST https://shop.test/api/orders
  broken image: https://shop.test/img/logo.png (404)
```

### Evidence

The existing `console-errors.txt` attachment, written on failure, keeps its name and also lists the network problems above, whether or not they were allowed. It always includes everything that was seen, allowed problems too, marked as allowed.

## Calls I made (the user can override)

- **Problems after the last step do not fail the intent.** The playback said they would count against the last step. But that step's `step:end` has already been sent by then, and re-opening it would change the event model. Instead they are only written to `console-errors.txt`, and only when the intent fails. A user who needs them can end with a step that waits for the page to settle.
- **Opt-in names:** `checks: { status4xx, thirdParty }` and `allow`.
- **Versions:** `intended` gets a minor bump for the new `Tools` method. `@intendedjs/playwright` gets a minor bump because existing intents can start failing; its peer range moves to the `intended` version that has `afterStep`. The bumps happen at release time.

## Left to the builder

- Exact filtering of Chromium's "Failed to load resource" console messages.
- How to detect "image": `request.resourceType() === 'image'`.
- Test fixtures: extend `packages/playwright/test/fixtures` with pages that throw, log errors, call a 500 endpoint, load a broken image, load a third-party 404, and load a missing favicon.

## Tests

Core (`packages/intended/test`):

- a check runs after later steps and not after the step that registered it
- a throwing check fails that step with the check's message
- a `given`/`when` failure from a check blocks the rest; a `then` failure from a check is soft
- checks do not run after failed, skipped or blocked steps
- async checks are awaited
- checks reset between attempts

Playwright (`packages/playwright/test`), one intent per default row and opt-in above, plus:

- `checks: false` passes a page with errors
- `allow` with a string and with a RegExp
- the failing step is the one during which the problem happened
- a 404 favicon does not fail by default
- `console-errors.txt` lists network problems

## Docs

- `packages/playwright/README.md`: a "Page checks" section with the defaults table, the options and the failure message.
- The tools reference in `docs/writing-intents.md` (or wherever `t.cleanup` is documented): `t.afterStep`.
- Do not edit CHANGELOG files by hand.
