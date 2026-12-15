# CLI

```
intended [run] [paths...] [options]   run intents (default command)
intended list [--json]                discover intents without running them
intended rerun --failed               rerun the last run's failures
intended spec [--format md|text]      print the living spec from intent titles
intended mcp                          MCP server on stdio (needs @intendedjs/mcp)
intended init [--e2e] [--agents]      scaffold config, an example and agent guidance
```

`intended --help` prints the same list. `intended --version` prints the package version.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Passed, or `rerun` when the last run had no failures. |
| 1 | A test failed, a file failed to load, or a run-scoped environment failed to start. |
| 2 | Bad arguments, missing config, or no previous run to rerun. |
| 3 | No intent files, or nothing matched the filters. `--pass-with-no-intents` turns this into 0. |

## Selection

| Flag | Effect |
| --- | --- |
| paths | A file, a directory, or a substring of a file path. |
| `--id <id>` | Exact intent id. Repeatable. An id ending in ` > ` selects that feature prefix. |
| `--grep <regex>`, `-g` | Case-insensitive match against the id. |
| `--tag <t>` | Keep intents that have the tag. Repeatable. Also selects [`projects.<tag>`](configuration.md#projects). |
| `--exclude-tag <t>` | Drop intents that have the tag. Repeatable. |
| `--changed [ref]` | Intent files affected by git changes since `ref` (default `HEAD`). |
| `--shard <i/n>` | Keep a stable slice of the selected ids. `2/4` is the second of four. |
| `--allow-only` | Permit `intent.only` when `CI` is set. |
| `--config <file>` | Config file. Default: `intended.config.ts` beside the working directory. |

`CI` is set when the variable is present and is not `0` or `false`.

## Execution

| Flag | Default | Effect |
| --- | --- | --- |
| `--isolation <mode>` | `file` | `file`, `intent`, or `serial`. |
| `--pool <kind>` | `threads` | `threads` or `processes`. |
| `--workers <n>` | CPUs minus 1 | Worker count. At least 1. |
| `--timeout <ms>` | `5000` | Per-intent timeout. |
| `--retries <n>` | `0` | Retry failures. A later pass is `flaky`. |
| `--repeat <n>` | `1` | Run each intent n times. Mixed results are `flaky`. |
| `--pass-rate <p>` | off | With `--repeat > 1`, require a passing fraction `0 < p <= 1`. Below it fails; meeting it with mixed outcomes is flaky. |
| `--seed <n>` | file order, longest first | Shuffle batches and seed `t.random()`. |
| `--bail [n]` | off | Stop scheduling after n failures. Bare `--bail` means 1. |
| `-u`, `--update-snapshots` | compare | Write new snapshot values and remove obsolete ones. |
| `--coverage` | off | Print coverage and write `.intended/coverage/lcov.info`. |
| `--coverage-min <pct>` | off | Fail when line coverage is below `pct`. Implies `--coverage`. |
| `--max-concurrency <n>` | `5` | Concurrent intents per worker. |
| `--watch` | off | Rerun the affected files when sources change. |
| `--inspect` | off | One process, the inspector, serial, retries and timeouts off. |
| `--inspect-brk` | off | The same, paused before the first test file loads. |
| `--pass-with-no-intents` | off | Exit 0 when nothing matches. |

`--pass-rate` counts only attempts that ran; skipped and todo attempts are left out. An explicit `--pass-rate` without `--repeat > 1`, or an invalid fraction, is exit 2. A configured `passRate` is ignored without repeat. Failure rerun commands preserve `--seed`, `--repeat` and `--pass-rate`. Without a threshold, repeat behavior is unchanged.

Details of isolation, named resource limits (`limits` and intent `uses`), projects and coverage are in [configuration](configuration.md).

## Output

| Flag | Effect |
| --- | --- |
| `--reporter <name[=file]>` | Repeatable. `tree`, `compact`, `ndjson`, `junit`, `teamcity`, `html[=dir]`. |
| `--output <file>` | Where `ndjson`, `junit` or `teamcity` goes when the spec has no `=file`. |
| `--json` | With `list`: print `{ v, intents, errors }`. |
| `--format md\|text` | With `spec`. Default `md`. |

The default reporter is `tree` on a terminal and `compact` otherwise. `tree` shows files, intents and steps, then expands failures. `compact` prints one line when everything passed, and on failure only the failing intent: steps, diff, context, the last 20 lines of output, and a rerun command.

`ndjson`, `junit` and `teamcity` write to stdout unless you set `=file` or `--output`. While a machine-readable reporter owns stdout, status lines stay off it, including under `--watch`.

`html` writes a self-contained `.intended/report/index.html` (or the directory you passed). Filters, search, diffs, context, output and screenshots are in the page. It opens from `file://`. Pair it with a console reporter:

```sh
intended --reporter compact --reporter html
```

`junit` is a JUnit XML file. Control characters and ANSI color are stripped. Measurements from `t.metric(name, value)` appear as testcase `<properties>` in JUnit and under Metrics on each intent in HTML. Only the final attempt's measurements are shown after retries or repeats.

`teamcity` prints TeamCity service messages, which JetBrains IDEs and TeamCity CI show as a live test tree: files, features, intents, and each step with its status, duration and location. Every node has an explicit `nodeId`, so intents from parallel workers never mix. A failing step with expected and actual values is a comparison failure, so the IDE offers a diff. Steps appear when their intent finishes, and after retries only the final attempt is shown.

## Commands

### list

```sh
intended list
intended list --json --tag e2e
```

Imports the files and prints ids. `--json` includes steps, locations, tags and load errors. Nothing is executed. Schema version is `1`. The event shapes are in [`packages/intended/schema/events.v1.json`](../packages/intended/schema/events.v1.json). `list --json` itself is `{ v: 1, intents, errors }`, not a run event.

### rerun

```sh
intended rerun --failed
```

Reads `.intended/last-run.json` and runs the intents that failed last time, with that run's `--seed` unless you pass another. A missing cache is exit 2. An empty failure list prints `nothing to rerun` and exits 0.

### spec

```sh
intended spec
intended spec --format text --grep checkout
```

Prints the feature and intent titles as a Markdown list, or as plain text. This is the living spec: it changes when the titles change.

### watch

```sh
intended --watch
intended --watch test/account.intent.ts
```

Runs once, then reruns the intent files affected by each save. `--reporter ndjson` stays valid across reruns: each rerun is a fresh `run:start` through `run:end`.

### init

```sh
intended init
intended init --e2e
intended init --agents
```

Creates files that are not already there.

| Flag | Writes |
| --- | --- |
| (none) | `intended.config.ts`, `test/example.intent.ts`, a `.gitignore` line for `.intended/` |
| `--e2e` | An e2e config, `e2e/support.ts`, `e2e/home.intent.ts`, and a GitHub Actions workflow sketch. Prints the Playwright install command. |
| `--agents` | An `AGENTS.md` section and `.claude/skills/intended/SKILL.md` |

### mcp

```sh
npx intended mcp
```

Starts the stdio server from `@intendedjs/mcp`. Exit 2 if that package is not installed. The tools are listed in [agents](agents.md).
