# Architecture

Intended has one rule that shapes everything else: **reporters, caches and agents only ever see the event stream.** Execution produces events; everything else consumes them.

```
 cli.ts ──► api.ts (coordinator) ──spawn──► pool.ts ──► worker.ts (thread or process)
              │  discover / filter / schedule                │ imports test files (dsl.ts registry)
              │  hard deadlines, crash recovery              │ execute.ts runs one intent
              │  run-scoped environments                     │ env.ts worker/intent environments
              ▼                                              │
        RunEvent stream  ◄────────── postMessage ────────────┘
              │
   ┌──────────┼──────────────┬──────────────┐
reporters.ts  cache.ts       @intendedjs/mcp   your tool
(tree, compact,(last-run,     (run_intents,   (--reporter ndjson)
 ndjson, junit) durations)     get_failure)
```

## Modules (`packages/intended/src`)

| Module | Responsibility |
| --- | --- |
| `dsl.ts` | `intent`, `feature`, `step`. A runtime `Builder` behind phase-typed interfaces (`IntentStart`, `AfterGiven`, `AfterWhen`, `AfterThen`). The `Merge` type implements context inference. Declarations go into a registry on `globalThis`, so duplicate module copies share it. |
| `execute.ts` | Runs one intent attempt: step order, soft `then`, `blocked`, `when.catching`, timeouts through an `AbortController`, LIFO cleanups, disposables, error normalization (`toErrorInfo`). |
| `worker.ts` | Worker entry. Imports files on demand (each once), answers `discover` with metadata, runs batches, handles retries and `--repeat`, attributes output to intents with `AsyncLocalStorage`, and routes uncaught errors to running intents. |
| `pool.ts` | `WorkerHandle`: one message interface over `worker_threads` and `child_process.fork`. |
| `api.ts` | The coordinator: config, file discovery, filters, sharding, batch building (isolation, concurrency, serial tag, longest first, seeded shuffle), dispatch, hard deadlines, crash replacement, bail, run environments, caches. Exposes `run()`, `list()`, `intentFiles()`. |
| `automock.ts` | Deep clones module exports into Node spies without executing original functions, constructors or accessors; preserves shared references and cycles. |
| `mock-import.ts` | Generation-tagged ESM imports and generation-scoped native CommonJS modules and require caches, with shared package dependencies and mock namespaces. |
| `jsx.ts`, `dom.ts` | Lazy TypeScript JSX transforms with source maps; user-installed DOM implementations and browser globals. DOM files use fresh workers so libraries capture the correct document. |
| `env.ts` | `defineEnvironment` with `run`, `worker` and `intent` scopes; `artifactPath`. |
| `reporters.ts` | `compact`, `tree`, `ndjson`, `junit`, and `renderSpec`. Pure event consumers. |
| `expect.ts`, `diff.ts`, `format.ts` | Assertions, LCS line diffs, the bounded and redacting context serializer. |
| `stack.ts` | Stack parsing; hides framework, `node:` and `node_modules` frames. |
| `coverage.ts` | Starts V8 precise coverage in each worker through `node:inspector`, maps block ranges to line, branch and function hits (type-only lines excluded via `stripTypeScriptTypes`), merges workers, adds files no intent loaded, renders the table and LCOV. |
| `packages/vscode` | The VS Code extension: a view over the CLI. `model.ts` turns `list --json`, the NDJSON event stream and LCOV into a tree and results without VS Code; `extension.ts` maps those onto the Testing API. Debug runs go through VS Code's Node debugger with `--inspect` and stream events through an NDJSON file. |
| `html-report.ts` | The `html` reporter: one static page rendered from events (all user text escaped), a small inline script for filters, search and copy, artifacts copied into the report folder. |
| `snapshots.ts` | `toMatchSnapshot` storage: the Markdown format, the deterministic serializer, the worker-side matcher (compare only) and the coordinator-side reconcile step (all writes, obsolete detection). |
| `cache.ts`, `changed.ts`, `random.ts`, `init.ts`, `cli.ts` | Run cache, git-affected files, seeded PRNG and manual clock, scaffolding, argument parsing. |

## Lifecycle of a run

1. **Prepare.** Load config, merge settings (flags, then `projects[tag]`, then config, then defaults), glob files, apply path and `--changed` filters.
2. **Discover.** Spawn up to `workers` workers, split files round-robin, and have each worker import its files. Node workers keep their registries. DOM files are discovered in separate workers and execute in fresh workers per file or intent batch. The coordinator sorts the results back into file order.
3. **Select.** `.only` (an error in CI unless `--allow-only`), `--grep`, tags, `--id`, `--failed`, then shard.
4. **Environments.** Start run-scoped environments and send their structured-clone-safe handles to every worker.
5. **Schedule.** Build batches: one per file (`file`), one per intent (`intent`), or one in total (`serial`). Concurrent intents are grouped and `serial`-tagged intents form a final phase. Batches are ordered longest first using `.intended/durations.json`, or shuffled with `--seed`.
6. **Execute.** Idle workers take batches. Before each limited attempt, workers request all named resources from a coordinator-owned queue, FIFO per resource (a request passes an earlier blocked one only when they share no resource); atomic grants precede execution and timeout accounting. Cleanup releases the grant, and worker termination releases all its grants and removes its waiters. Bail cancels waiters that have not started an intent, while running intents finish their attempts. The coordinator arms a hard deadline (`2 × timeout + 2s`) at every `intent:start`. A worker that misses it is killed and replaced, its in-flight intent becomes `timeout`, and the rest of its batch is requeued. An unexpected exit marks in-flight intents `crashed`.
7. **Finish.** Shut workers down gracefully, which tears down worker environments. Then tear down run environments, write the caches and emit `run:end` last.

## Teardown order

Intent cleanups run first, then worker environments, then run environments. Inside an intent, cleanups run LIFO. Disposable values a step returns are disposed *after* the cleanups that the same step registered, because those cleanups may still need the resource (Playwright saves its trace before the context closes).

## Typing

`Merge<C, R>` adds `Awaited<R>` to the context when it extends `Record<string, unknown>`. Object literal types do, and class instances do not. That matches the runtime rule (only plain objects merge). One known asymmetry: an `interface`-typed plain object merges at runtime but not in the types. The types stay a safe subset of the runtime context. See ADR 0002.

## Testing the framework

The framework tests itself. Most suites copy a fixture project into a temp directory, run the real CLI with `--reporter ndjson` and assert on the events, so every test goes through the user path. `golden/` holds reporter snapshots (`UPDATE_GOLDEN=1` to refresh), `schema.intent.ts` validates every event with Ajv, and `types.test-d.ts` is checked by `pnpm typecheck`.
