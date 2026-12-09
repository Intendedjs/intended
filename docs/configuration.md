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
| `include` | `**/*.intent.{ts,mts,js,mjs}` | Globs relative to the project root. |
| `exclude` | none | Globs removed after `include`. |
| `isolation` | `file` | `file`: one batch per file. `intent`: each intent can run on its own. `serial`: one worker, one intent at a time. |
| `pool` | `threads` | `threads` or `processes`. Use processes when a worker needs its own network, env, or native state. |
| `workers` | CPU count minus 1, at least 1 | Parallel workers. `serial` forces 1. |
| `timeout` | `5000` | Per-intent milliseconds. A step timeout is separate, on the step. |
| `retries` | `0` | Extra attempts after a failure. A pass after a fail is `flaky`. |
| `maxConcurrency` | `5` | How many `intent.concurrent` intents overlap inside one worker. |
| `basePort` | `40000` | `t.worker.port` is `basePort + workerIndex * 10`. |
| `environments` | none | Run-scoped services. See below. |
| `projects` | none | Partial settings applied when that tag is selected. |
| `coverage` | see [coverage](#coverage) | Which source files `--coverage` counts. |
| `redact` | none | Extra hiding for the context printed on failure. |

`node_modules`, `dist`, `.intended` and `.git` are never searched.

A path on the command line narrows `include`. `intended test/account.intent.ts` runs that file. `intended test` runs the directory. A path that does not exist is matched as a substring of the file path.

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
