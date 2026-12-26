# Agents and editors

Intended's output is a versioned event stream. The terminal reporters, the HTML report, the VS Code extension and the MCP server all read that stream. They do not scrape arbitrary log lines. The shapes are in [`packages/intended/schema/events.v1.json`](../packages/intended/schema/events.v1.json). The design is [ADR 0003](adr/0003-event-stream-is-the-only-interface.md).

## Discovery without running

```sh
intended list --json
```

Each intent includes its id, file, location, feature names, tags, mode, timeout and steps. A file that failed to load is in `errors` and the command exits 1. An agent can see what is already specified before it edits anything.

`intended spec` prints the same titles as Markdown, which is a readable contract for a pull request.

## A failure an agent can act on

The `compact` reporter is the default when stdout is not a terminal. A green run is one line. A red run is the failing step, the diff, the context, captured output and:

```
rerun: intended run --id 'test/account.intent.ts::withdrawing cash'
```

```sh
intended --reporter ndjson=run.ndjson
```

Each line is one event with `"v": 1`:

| `type` | When |
| --- | --- |
| `run:start` | After discovery, before intents run. Names the Intended and Node versions, the platform, and the `--tag` selection, `--shard` slice and `--repeat` count when given. |
| `intent:start` | An attempt starts. |
| `step:end` | A step finished. `status` is `passed`, `failed`, `timeout`, or `blocked`. |
| `intent:end` | An attempt finished. `final: true` is the one that decides the intent. `rerun` is set on final failures and flakes. `tags` lists the intent's tags, when it has any. Optional `metrics: Record<string, number>` contains that attempt's named finite numbers; omitted when empty. Final results use only the final attempt's measurements, including retries and repeats. |
| `log` | A chunk of stdout or stderr, attributed to an intent when the runner can tell. |
| `run:error` | Config, load, environment, or inline-snapshot problem. The run can still finish. |
| `run:end` | Always last. Counts, duration, and snapshot totals when any snapshot changed. |

To count trials, read every `intent:end` of a run whose `run:start` has `repeat`: each attempt is one trial. Without `repeat`, attempts after the first are retries, and only the final one counts. A final `status` covers all the attempts, so a passing last repeat can end `flaky`, or `failed` below `--pass-rate`. `attemptStatus` then holds that attempt's own result; `attemptStatus ?? status` is right for every attempt.

Optional fields are additive within schema version 1. Discovery metadata includes `uses` when an intent declares named resources. MCP run output includes an optional `metrics` map keyed by intent id, and failure results and `get_failure` include the intent's metrics.

`blocked` means an earlier `given` or `when` failed, so this step did not run. `flaky` means retries or `--repeat` disagreed. `timeout` means the intent or a step exceeded its limit. `crashed` means the worker died, or this intent was on a worker that was replaced.

## MCP

```sh
npm i -D @intendedjs/mcp
```

Register a stdio server that runs `npx intended mcp` in the project root. For Claude Code: `claude mcp add intended -- npx intended mcp`.

| Tool | What the agent gets |
| --- | --- |
| `list_intents({ grep?, tags?, files? })` | Intents, steps and locations. Does not run them. |
| `run_intents({ ids?, grep?, tags?, files?, update_snapshots? })` | A compact report and counts. `update_snapshots` accepts changes, like `-u`. |
| `rerun_failed()` | The last run's failures. |
| `get_failure({ id })` | The failing step, error, diff, a source excerpt, context, output, and small text artifacts inlined. |
| `get_spec({ grep? })` | The Markdown spec. |
| `get_coverage({ grep?, tags?, files?, max_files? })` | A coverage run. The least covered files, their uncovered functions, and the source of lines that never ran. |

`intended init --agents` writes a short `AGENTS.md` section and a skill file that point an agent at these tools and at the context rules.

The [shop's seeded failure](../examples/shop/README.md#a-failure-left-in-on-purpose) is a deliberate wrong expectation. `get_failure` returns the received discount, and the accessibility snapshot shows the cart the browser actually rendered.

## VS Code

The [extension](../packages/vscode/README.md) is a view over the same CLI:

| Action | Command |
| --- | --- |
| Discover | `intended list --json` |
| Run | `intended --id … --reporter ndjson` |
| Debug | the same, under the Node debugger with `--inspect` |
| Coverage | `--coverage`, then `.intended/coverage/lcov.info` |
| Update snapshots | the same with `-u` |
| Continuous | `intended --watch --reporter ndjson` for the selection |

The Testing view shows files, features, intents and each step on its source line. A reusable `steps()` group nests under its own node and opens the shared file. A file that fails to load shows the error in the tree.

## Programmatic use

`intended/api` exports `run`, `list` and `intentFiles` for a tool that wants the coordinator without the CLI. `run(options, onEvent)` never throws for a test failure. Failures arrive as events, and the returned `exitCode` matches the CLI. Reporter factories live in `intended/reporters`.
