# Configuration

Intended runs with no config file. Add `intended.config.ts` when you need a longer timeout, a shared service, or different settings for a tag.

```ts
import { defineConfig } from 'intended'

export default defineConfig({
  timeout: 10_000,
  include: ['test/**/*.intent.ts', 'e2e/**/*.intent.ts'],
  exclude: ['e2e/manual/**'],
})
```

The file must default-export the object `defineConfig` returns. Looked up, in order: `intended.config.ts`, `intended.config.mts`, `intended.config.js`, `intended.config.mjs`, next to the directory you launched from. `--config path` selects another file, and a missing path is an error.

`npx intended init` writes a starting config and ignores `.intended/` in git.

## Settings

Flags win, then the `projects` entry for each `--tag` you passed, then this file, then the defaults.

| Field | Default | Meaning |
| --- | --- | --- |
| `include` | `**/*.intent.{ts,mts,js,mjs,tsx,jsx}` | Globs relative to the project root. |
| `exclude` | none | Globs removed after `include`. |
| `isolation` | `file` | `file`: one batch per file. `intent`: each intent can run on its own. `serial`: one worker, one intent at a time. |
| `pool` | `threads` | `threads` or `processes`. Use processes when a worker needs its own network, env, or native state. |
| `workers` | CPU count minus 1, at least 1 | Parallel workers. `serial` forces 1. |
| `timeout` | `5000` | Per-intent milliseconds. A step timeout is separate, on the step. |
| `retries` | `0` | Default extra attempts after failure. Override with an intent's `{ retries }` or `t.retries(n)` during execution. A pass after a fail is `flaky`. |
| `passRate` | none | Minimum passing fraction under `--repeat > 1`, with `0 < passRate <= 1`. Ignored without repeat. |
| `limits` | none | Named resource caps, for example `{ db: 2, stripe: 1 }`. Values must be positive safe integers. |
| `maxConcurrency` | `5` | How many `intent.concurrent` intents overlap inside one worker. |
| `basePort` | `40000` | `t.worker.port` is `basePort + workerIndex * 10`. |
| `resolveExtensions` | `false` | Resolve extensionless TypeScript imports, `.js`/`.mjs` imports of `.ts`/`.mts` files, and folders with `index.ts`. |
| `environment` | `node` | `node`, `jsdom` or `happy-dom`. DOM packages are installed by your project; each file has its own worker and DOM. See [component tests](#jsx-and-dom-component-tests). |
| `transformTypes` | `false` | Run workers with Node's `--experimental-transform-types` to support enums and parameter properties, and drop imports used only as types, as tsc does. |
| `alias` | none | Import aliases, as tsconfig `paths` or a bundler alias: `{ '@/*': './src/*' }`. See [aliases](#aliases). |
| `environments` | none | Run-scoped services. See below. |
| `projects` | none | Partial settings applied when that tag is selected. |
| `coverage` | see [coverage](#coverage) | Which source files `--coverage` counts. |
| `redact` | none | Extra hiding for the context printed on failure. |

`node_modules`, `dist`, `.intended` and `.git` are never searched.

A path on the command line narrows `include`. `intended test/account.intent.ts` runs that file. `intended test` runs the directory. A path that does not exist is matched as a substring of the file path.

### TypeScript imports

Set `resolveExtensions: true` to keep bundler-style imports such as `./math` or NodeNext imports such as `./math.js` when the source is `math.ts`. It also supports `./lib` for `lib/index.ts`. The setting can be overridden under `projects` for a selected tag.

Node's normal resolution runs first, so a real `math.js` still wins. Only when a relative or absolute file import fails to resolve does Intended try these candidates, in order, using the first that is a file:

1. Replace a trailing `.js` with `.ts`, then `.tsx`.
2. Replace a trailing `.jsx` with `.tsx`, or `.mjs` with `.mts`.
3. Append `.ts`.
4. Append `.mts`.
5. Append `.tsx`, then `.jsx`.
6. Append `/index.ts`, `/index.tsx`, then `/index.jsx`.

This applies to test files and their transitive imports in both worker pools. Bare package imports, `node:` imports and `#internal` imports keep Node's normal resolution. The config file loads before settings are known, so its own imports must still name real files.

`resolveExtensions` does not transform TypeScript syntax. Set `transformTypes: true` to run `enum` and parameter properties using Node's experimental TypeScript transform in either worker pool. It also drops imported names a file uses only as types, as tsc, esbuild and ts-jest do. Native type stripping keeps them, so `import { User } from './types'` fails to link when `User` is only a type, unless it is written `import type`. This applies to the project's own TypeScript files, not to `node_modules`. A name that also appears in code as a property key is kept. Like `resolveExtensions`, it can be overridden under `projects` for a selected tag. The default is `false`, using native type stripping only. Intended suppresses the transform's ExperimentalWarning in workers; other warnings are unchanged. The config file itself still needs erasable syntax because it loads before settings are known.

### JSX and DOM component tests

`.intent.tsx` and `.intent.jsx` files are discovered automatically. Project `.tsx` and `.jsx` modules are transformed with TypeScript, without a bundler. Install `typescript` as a dev dependency to enable JSX; it is an optional peer and is never loaded by Node-only suites. The default is React's automatic JSX runtime. The nearest `tsconfig.json` (including `extends`) can set `jsx: "react"` with `jsxFactory` and `jsxFragmentFactory`, or `jsx: "react-jsx"` with `jsxImportSource`. `preserve` settings use the automatic runtime so the result runs in Node. JSX transforms also remove types and type-only imports; ordinary `.ts` files still use Node's type stripping and the `transformTypes` setting above. Install the JSX runtime your components use, such as `react`.

Install a DOM implementation in the project running the tests:

```sh
pnpm add -D typescript jsdom @testing-library/react
# Or install happy-dom and set environment: 'happy-dom'.
```

```ts
import { defineConfig } from 'intended'

export default defineConfig({
  environment: 'jsdom',
  resolveExtensions: true,
})
```

The DOM is available before static imports, so Testing Library's `screen` sees the right document:

```tsx
import { intent, expect } from 'intended'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { Counter } from './Counter'

intent('increments the counter', (_, t) => {
  t.cleanup(cleanup)
  render(<Counter />)
  fireEvent.click(screen.getByRole('button', { name: 'Count: 0' }))
  expect(screen.getByRole('button').textContent).toBe('Count: 1')
})
```

Each file gets a fresh worker, module cache and DOM, in either pool. Intents within that file share the DOM, so register component cleanup with `t.cleanup`. `isolation: 'intent'` gives each intent its own worker and DOM, including intents marked concurrent. `serial` uses one worker slot but still isolates files. Retries and repeats share their batch's DOM, so clean up after failures too. Worker-scoped services end with the batch. DOM windows close after those services, before the worker exits.

The URL is `http://localhost/`, allowing storage and relative URLs. Browser globals and DOM event constructors are exposed; Node's timers, process, fetch and performance remain available. The selected DOM implementation determines browser API support. You can put `environment` under `projects` to enable it only for a selected tag. The config itself loads in Node before the DOM exists.

Source locations, inline snapshots, module mocks and coverage work with the original JSX source. JSX and DOM support do not compile `.vue` or `.svelte` single-file components, load CSS or assets, or run bundler plugins. Use JavaScript or precompiled components for those frameworks, or [Playwright](../packages/playwright/README.md) for the full application. The design is recorded in [ADR 0007](adr/0007-jsx-and-dom.md).

### Aliases

`alias` maps import specifiers to files, as tsconfig `paths`, Vite's `resolve.alias` or Jest's `moduleNameMapper` do:

```ts
export default defineConfig({
  alias: { '@/*': './src/*', '@/ui/*': './ui/*', '~env': './src/env.ts' },
})
```

- Targets are relative to the config file. A `*` in the key matches any text, which replaces the `*` in the target.
- An exact key wins, then the wildcard key with the longest prefix, as in TypeScript. Each key has one target.
- An aliased import may leave out the extension or name a folder, whether or not `resolveExtensions` is on: the target is tried as written, then with the [candidates above](#typescript-imports), then with `.js`, `.mjs` and `/index.js`. An alias that matches but finds no file is an error that names the path it tried.
- Aliases apply in test files and everything they import, and in [`mockImport`](writing-intents.md#module-mocks) entries and keys. They are not read from other configs at run time. During migration, the codemod copies tsconfig `paths`, supported static Vite/Vitest `resolve.alias` entries and simple anchored Jest `moduleNameMapper` rules into `alias`. See [Alias migration](../packages/codemod/README.md#alias-migration) for supported shapes, ordering and TODOs.

### Projects

```ts
export default defineConfig({
  timeout: 5_000,
  projects: {
    e2e: { timeout: 30_000, pool: 'processes', isolation: 'intent' },
  },
})
```

`intended --tag e2e` uses the `e2e` settings. Several `--tag` values are merged in the order you passed them. A flag such as `--timeout 1000` still overrides the project.

The tag `serial` is also special at schedule time: those intents run in a final phase, one at a time, after the others. That is independent of `projects.serial`.

### Isolation

| Mode | What runs together |
| --- | --- |
| `file` | Intents in one file share a worker batch. Different files run in parallel. |
| `intent` | Each intent is its own batch, except `intent.concurrent` neighbors, which share a batch up to `maxConcurrency`. |
| `serial` | One worker. Intents run one by one. |

Inside a batch, non-concurrent intents run one by one. Consecutive `intent.concurrent` intents run with `Promise.all`, up to `maxConcurrency`.

`--seed n` shuffles batches and seeds `t.random()`. Without a seed, longer batches (from `.intended/durations.json`) start first.

### Named concurrency limits

```ts
export default defineConfig({
  limits: { db: 2, stripe: 1 },
})
```

Declare resources with `intent('charges a card', { uses: ['db', 'stripe'] }, body)`. Each attempt holds one slot in every named limit, from before its first setup step until after all cleanup and disposals. Retries and repetitions release and acquire separately. Duplicate names use one slot. Names must be non-empty strings; an unknown name is a discovery error, including in `list`, even if filters would exclude that intent.

The coordinator grants all requested slots atomically across threads, processes and concurrent intents in one worker. Waiting never holds a partial set, so resource ordering cannot deadlock. Requests are FIFO per resource: a request passes an earlier blocked one only when they share no resource, so nothing starves and a busy `stripe` never holds up intents that only use `db`. Waiting time counts toward neither the intent timeout nor the coordinator's hard deadline. Worker death releases its slots after termination; bail cancels requests for intents that have not started, while running intents finish their retries or repetitions. Intents without `uses`, skipped declarations and todos do not consume slots. Limits work with all isolation modes; serial isolation still runs one intent at a time.

### Repeat pass rate

`intended --repeat 10 --pass-rate 0.9` requires at least nine passing attempts per intent. All passing is `passed`; meeting the threshold with any non-passing attempt is `flaky`; falling below it is `failed` with the observed count and required percentage. The rate counts only attempts that ran: skipped and todo attempts are left out, so an intent that skips every attempt stays `skipped`. Without `passRate`, repeat and retry outcomes keep their existing behavior. `--retries` is unaffected.

A configured `passRate` is validated but ignored when repeat is 1, so a project can set its repeat policy without changing ordinary runs. An explicit CLI or API `passRate` requires repeat greater than 1. Invalid fractions are usage/config errors (exit 2). Repeat and pass-rate flags are included in failure and flake rerun commands.

## Environments

An environment is a service with a setup and a teardown. Use it as a step. The handle is merged into the context under the name you chose.

```ts
import { defineEnvironment } from 'intended'

export const db = defineEnvironment('db', {
  scope: 'worker',
  async setup({ worker }) {
    return openDatabase(`test_${worker?.index ?? 0}`)
  },
  async teardown(handle) {
    await handle.close()
  },
})
```

```ts
intent('lists users')
  .given(db)
  .when('querying', async ({ db }) => ({ rows: await db.query('select 1') }))
  .then('one row', ({ rows }) => expect(rows).toHaveLength(1))
```

| Scope | Lifetime | Setup receives |
| --- | --- | --- |
| `intent` | This intent. Teardown is registered with `t.cleanup`. | `root`, `worker`, `t` |
| `worker` | Once per worker, torn down when the worker shuts down. | `root`, `worker` |
| `run` | Once, in the coordinator, before any worker runs. Torn down after workers stop. | `root` |

List `run` environments in `environments`. The handle is sent to every worker and must survive `structuredClone`. If a run environment is used as a step and is missing from the config, that step throws.

```ts
export default defineConfig({
  environments: [shop],
})
```

Teardown order: intent cleanups (last in, first out), then the disposables those steps returned, then worker environments, then run environments.

`@intendedjs/playwright` and `@intendedjs/http` are built on this. The [shop example](../examples/shop/README.md) starts one HTTP server for the whole run and a browser per intent.

## Coverage

`intended --coverage` prints line, branch and function totals and writes `.intended/coverage/lcov.info`. `--coverage-min 80` fails the run when line coverage is under 80. It implies `--coverage`.

Every JS and TS file under the root is included, even files no intent loaded (those sit at 0%). Left out by default: intent files, `*.test-d.ts`, declaration files, config files, snapshots, and the directories `node_modules`, `dist`, `build`, `coverage`, `.intended` and `.git`.

```ts
export default defineConfig({
  coverage: {
    include: ['src/**'],
    exclude: ['src/generated/**'],
  },
})
```

`exclude` is added to the defaults. Coverage uses V8 in each worker and maps ranges back onto your `.ts` source, because Node's type stripping keeps the offsets. Type-only lines are not counted. A worker killed for a hang does not contribute coverage.

## Redaction

The context printed on a failure is passed through `redact`. Return the string `'[redacted]'` to hide a value.

```ts
export default defineConfig({
  redact(value, key) {
    if (key === 'password' || key === 'token') return '[redacted]'
  },
})
```

## Debugging

`--inspect` and `--inspect-brk` force one process worker, serial execution, no retries, and a timeout long enough that a breakpoint does not fire it. Attach from `chrome://inspect` or from VS Code. The [extension](../packages/vscode/README.md) does this for you.
