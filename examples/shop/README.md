# Shop

A small store, and the tests you would write for it. The server keeps users, carts and orders in memory. Every record hangs off an email, and each intent uses its own email, so the browser suite can run in parallel against one process.

```sh
cd examples/shop
pnpm install          # from the repo root, once
pnpm test             # pricing rules, no browser
pnpm e2e              # API and browser intents
pnpm start            # the same server, for a person, on port 3000
```

From a published install the same commands are `npx intended test` and `npx intended --tag e2e`, after `npm i -D intended @intendedjs/http @intendedjs/playwright` and `npx playwright install chromium`.

`pnpm e2e` needs Chromium. The unit file does not.

## What each file is doing

| File | What it shows |
| --- | --- |
| [`src/server.ts`](src/server.ts) | The app. `priceCart` is a pure function. `createShop()` is the HTTP server. |
| [`test/pricing.intent.ts`](test/pricing.intent.ts) | Tables, a reusable step, a `steps()` group, `when.catching`, a snapshot, `expect.any`. |
| [`e2e/support.ts`](e2e/support.ts) | One server for the whole run. A user per intent. A login cached per worker. Shared `steps()` groups: `aLoggedInShopper` (setup) and `theCartShows` (checks). |
| [`e2e/api/endpoints.intent.ts`](e2e/api/endpoints.intent.ts) | HTTP, including 400 and 409, without a browser. |
| [`e2e/auth/login.intent.ts`](e2e/auth/login.intent.ts) | The login form, a bad password, and a redirect back. |
| [`e2e/auth/session.intent.ts`](e2e/auth/session.intent.ts) | The session cache: a second browser context logs in without the form. |
| [`e2e/cart/checkout.intent.ts`](e2e/cart/checkout.intent.ts) | A purchase, the cart totals and an empty cart. Setup and checks come from the groups in `support.ts`. |
| [`e2e/cart/isolation.intent.ts`](e2e/cart/isolation.intent.ts) | Six shoppers at once. Each cart count would be wrong if data leaked. |
| [`e2e/ui/accessibility.intent.ts`](e2e/ui/accessibility.intent.ts) | An accessibility snapshot of the home page and a phone viewport. |
| [`seeded/discount.intent.ts`](seeded/discount.intent.ts) | A wrong expectation, on purpose, for the agent demo. |
| [`intended.config.ts`](intended.config.ts) | The shared server, a 20s timeout, and process isolation for the `e2e` tag. |

## Tests grouped by folder

The browser and HTTP intents live in a folder per area: `e2e/api`, `e2e/auth`, `e2e/cart` and `e2e/ui`. Shared setup stays in `e2e/support.ts`, imported as `../support.ts`. Run one area by naming its folder:

```sh
pnpm intended e2e/auth     # every intent under e2e/auth
pnpm intended e2e          # all of them
```

The VS Code Testing view shows the same folders, and its run button on a folder runs what is inside.

## Pricing, without a browser

`test/pricing.intent.ts` imports `priceCart` and checks it directly. Pro is 10% off, rounded. A tee ($26.00) and a cap ($22.00) are $48.00, then $43.20. That is the same arithmetic the checkout page prints. The shop config still starts the HTTP server for this run, because `environments` is run-scoped. The pricing file never calls it.

```sh
pnpm test
intended -u test/pricing.intent.ts   # accept a snapshot after the catalog changes
```

The snapshot file is `test/__snapshots__/pricing.intent.ts.snap.md`. It is committed. CI fails if it is missing.

## One server, many intents

`shop` is a run-scoped environment. The coordinator starts it once, sends `{ url }` to every worker, and closes it at the end. It is listed in `environments` in the config. The handle is structured-clone-safe: a URL string, not the live `Server`.

```ts
export const shop = defineEnvironment('shop', {
  scope: 'run',
  async setup() {
    const server = createShop()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    servers.set(url, server)
    return { url }
  },
  teardown: ({ url }) => new Promise<void>((resolve) => servers.get(url)!.close(() => resolve())),
})
```

The `Server` object stays in the coordinator, in a map keyed by that URL. Workers only receive `{ url }`.

Browser intents opt into a different pool:

```ts
projects: {
  e2e: { pool: 'processes', isolation: 'intent' },
},
```

`intended --tag e2e` uses those settings. Each intent gets its own batch, in its own process, so a browser crash in one intent does not take the others with it.

## A user who cannot collide

`aUser` builds the email from `t.namespace`, which is unique per attempt:

```ts
const user = { email: `${t.namespace}@example.test`, password: 'correct horse battery', plan }
```

`cart/isolation.intent.ts` runs six of these at once. Each shopper adds a different number of mugs and then asserts that exact quantity, plus an empty order list. A shared cart would fail those checks.

## Login once per worker

`loggedIn` is `session()` from `@intendedjs/playwright`. The first intent for an email fills the form. Later intents on that worker reuse the cookies. `auth/session.intent.ts` checks the cache by opening a second context and reading `logins` from `GET /api/me`. The server counts logins, and the assertion is `1`.

`browser()` gives the intent a fresh context and page. On failure it attaches a trace, a screenshot, an accessibility snapshot and any console errors. `HEADED=1` shows the window. `SLOWMO=250` slows it down.

The accessibility intent compares `page.locator('body').ariaSnapshot()` with the core `expect`. Playwright's `toMatchAriaSnapshot` only runs inside Playwright's own runner.

## The HTTP suite

`api(({ shop }) => shop.url)` adds an `api` client that speaks JSON and keeps a cookie jar. Non-2xx responses resolve, so the test asserts on `status`:

```ts
.when('creating bad and duplicate users', async ({ api, user }) => ({
  bad: await api.post('/api/users', { email: 'x@example.test', password: 'p', plan: 'gold' }),
  dup: await api.post('/api/users', user),
}))
.then('a bad plan is a 400', ({ bad }) => expect(bad.status).toBe(400))
.and('a duplicate is a 409', ({ dup }) => expect(dup.status).toBe(409))
```

## A failure left in on purpose

`seeded/discount.intent.ts` expects a $5.00 discount. The real discount is $4.80. It is excluded from the normal config (`exclude: ['seeded/**']`) and has its own config:

```sh
npx intended --config intended.seeded.config.ts --reporter compact
```

The compact report names the step, the received string `−$4.80`, and the trace, screenshot and accessibility snapshot. `get_failure` on the MCP server returns the same expected and actual values, with the accessibility snapshot inlined. `test/diagnosis.intent.ts` is the framework's check that this stays true. It is tagged `e2e`, so `pnpm test` skips it and `pnpm e2e` runs it.

## Routes the tests use

| Request | Behavior |
| --- | --- |
| `GET /api/health` | `{ ok: true }` |
| `POST /api/users` | 201, 400 when `plan` is not `free` or `pro`, 409 when the email exists |
| `POST /api/login` | Sets a session cookie, or 401 |
| `GET /api/me` | The user, including how many times they have logged in |
| `GET /api/orders` | Orders for the logged-in email only |
| `GET /`, `GET /login`, `POST /login` | Home and the form |
| `GET /products`, `POST /cart`, `GET /cart`, `POST /checkout` | The pages. Cart and checkout require a session. |

Prices are integer cents. The HTML prints them as dollars. The Pro discount line uses a minus sign (`−`), which is why the seeded failure's expected text has to match that character.

## Where to read next

- [Writing intents](../../docs/writing-intents.md) for `t.namespace`, groups and tables.
- [Configuration](../../docs/configuration.md) for environments and projects.
- [Agents](../../docs/agents.md) for `get_failure` and the compact reporter.
