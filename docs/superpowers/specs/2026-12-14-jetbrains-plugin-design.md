# JetBrains plugin for Intended - design

Status: draft for approval, 2026-12-14

## Intent and why

Bring Intended to JetBrains IDEs (WebStorm, IntelliJ IDEA Ultimate and the other IDEs with JavaScript support) so their users can run and debug intents from the editor and see results down to each given/when/then step.

Two reasons, both binding:

- **Community contribution.** It has to be genuinely useful and dependable for real users, not a demo.
- **Portfolio.** It should show off what makes Intended different (step-level results) and be built the idiomatic JetBrains way, with a clean boundary between the runner and the IDE.

## Goals (v1, option "B")

1. **Gutter run icons** on every intent, and on each `feature` group: Run / Debug / Rerun.
2. **Native test tree** in the IDE's Run tool window: file > feature > intent > step, with a pass/fail/skip status and duration on each node, live as the run progresses.
3. **Step-level results**: each given/when/then step is its own node. A failing step carries its error, and expected/actual values open in the IDE's diff viewer when the error has them.
4. **Navigation**: double-click (or F4) on any node jumps to its source.
5. **Rerun failed**, and rerun of any single node from the tree.
6. **Debug** any intent under the IDE's Node.js debugger, with breakpoints in intent and source files.
7. **Run configuration** type "Intended" (project root, Node interpreter, selection, extra CLI args), created automatically from the gutter and editable by hand.
8. **`intended --reporter teamcity`** in the CLI: the IDE protocol, also useful in TeamCity CI on its own.

## Non-goals (v1)

- Coverage, watch mode, a Features/Steps tool window, a failure inspector, Pro features. Later versions can add them.
- Supporting `intended` < 0.1.2 (the version that ships the reporter). The plugin detects it and says to update.
- Community editions without the JavaScript plugin (IntelliJ IDEA Community, PyCharm Community). The JavaScript plugin is a hard dependency.

## Anti-goals

- Copying VS Code's UI. Use JetBrains' own panels (SMTestRunner, run configurations, gutter markers).
- Duplicating runner logic in Kotlin. The CLI is the source of truth for discovery, selection and results.
- A tree that lies: steps nested under the wrong intent when intents run in parallel would make the plugin worse than not having it.

## Constraints

- **Parallel, interleaved events.** Intents run in worker pools. Their events interleave on one stream, so the reporter must use explicit `nodeId`/`parentNodeId` on every message, never implicit "last started" nesting.
- **No `step:start`, and retries replay steps.** SMTestRunner cannot reopen a node, so the reporter buffers each intent's `step:end` events and emits the step nodes (started and finished together) when the intent's final `intent:end` arrives; a non-final attempt's steps are dropped. Steps therefore appear when their intent ends, not one by one (decided while planning).
- **Retries / flaky.** `intent:end` can arrive several times (`attempt`, `final`). Only the `final` one closes the node; a flaky pass shows as passed with a "flaky (attempt n)" note in its output.
- **Statuses**: passed, failed, timeout, crashed (failed); skipped, todo (ignored, with reason); blocked (ignored, "blocked by an earlier step"); flaky (passed, annotated).
- **Run-level errors** (`run:error`, e.g. a file that fails to import) must be visible: as a failed node under that file when `file` is set, otherwise as a failed top-level node.
- **Toolchain**: IntelliJ Platform Gradle Plugin 2.x, Kotlin, JDK 21. The minimum IDE build is the oldest that the current Gradle plugin supports comfortably (target 2024.3+). Local machine has JDK 17 today; JDK 21 must be installed.
- **No CI** for the plugin until the user says so (same policy as intended-cloud).

## Approaches considered

1. **TeamCity reporter in the CLI, thin plugin (chosen).** `intended --reporter teamcity` prints IDE-native service messages; the plugin runs the CLI and feeds stdout to SMTestRunner. Escaping and tree logic sit in TypeScript next to the other reporters, covered by the existing tests; TeamCity CI users benefit with no plugin. Cost: requires `intended` >= 0.1.2.
2. **Plugin converts ndjson in Kotlin.** No CLI change, works with 0.1.1, but duplicates the event-to-tree mapping that VS Code's `model.ts` already does, is harder to test, and gives CI nothing.

The user chose 1.

## Decided how

### CLI: `--reporter teamcity`

- New entry in `REPORTERS` (`packages/intended/src/reporters.ts`), listed in `--help` and `docs/cli.md`. Writes to stdout (or `=file` / `--output`, like ndjson/junit) and owns stdout the way ndjson and junit do.
- Emits `##teamcity[...]` service messages with TeamCity escaping (`|'`, `|n`, `|r`, `|[`, `|]`, `||`, `|0xNNNN` for non-ASCII line/paragraph separators).
- Tree, all with `nodeId`/`parentNodeId` (root parent `0`):
  - `testSuiteStarted` per file (nodeId = relative file path), per feature (nodeId = intent-ID prefix `file::Feature > `), opened lazily on the first intent in it.
  - `testSuiteStarted` per intent at `intent:start` (nodeId = intent ID). Intents are suites because they have step children.
  - `testStarted` + `testFinished` (or `testFailed` / `testIgnored`) per step at `step:end` (nodeId = `<intentId>::step:<index>`), with `duration`.
  - `intent:end` (final): if the intent failed with an error not owned by a step (hooks, timeouts, crashes), a synthetic failed child "(intent)" carries it so SMTestRunner shows it; then `testSuiteFinished`.
  - File and feature suites close at `run:end`.
- `locationHint` on every node: `intended://<file>:<line>:<column>`, the runner's own `loc` (relative to the project root); the plugin's locator resolves it against the run configuration's working directory. Reporters only see events, and today `intent:start` and `step:end` carry no `loc`, so both events gain an optional `loc` field (and `intent:start` an optional `features` list, so the reporter never has to split titles out of IDs) (additive, stays `v: 1`; the ndjson stream and the VS Code extension are unaffected). Files point at line 1; features point at their first intent (my call: features have no `loc` of their own today).
- `metainfo` on intent and step nodes holds the intent ID, which rerun-failed uses.
- Errors: `message`, `details` (stack), and `expected`/`actual` + `type='comparisonFailure'` when the error carries both.
- `log` events with an `id` go to `testStdOut`/`testStdErr` on that intent; others go to plain stdout.
- Run start: `testingStarted`, `testCount count='N'`. Run end: `testingFinished`.
- The `intendedVersion` goes out in the first message, so the plugin can check it.

### Plugin: `packages/jetbrains`

- Kotlin + Gradle (IntelliJ Platform Gradle Plugin 2.x), its own build; not part of the pnpm workspace scripts. Depends on bundled `JavaScript` and `NodeJS` plugins.
- **Run configuration** `IntendedRunConfiguration`: working dir (project root containing the `intended` package), Node interpreter (the IDE's `NodeJsInterpreterRef`, so nvm/fnm/Volta interpreters configured in Settings just work), selection (all / file / `--id` list), extra args. Finds the CLI the same way VS Code does: resolve `intended/package.json` from the root, read `bin`.
- **Run**: `node <cli> run <selection> --reporter teamcity` with `CI=` and `NO_COLOR=1`. SMTestRunner (`SMTRunnerConsoleProperties` + default converter) consumes stdout.
- **Locator** `IntendedTestLocator` resolves `intended://file:line:col` to a PSI element.
- **Rerun failed**: an `AbstractRerunFailedTestsAction` that collects failed intents' IDs and reruns with `--id` for each (steps rerun via their intent).
- **Gutter**: `RunLineMarkerContributor` on JS call expressions whose callee is `intent` or `feature` imported from `intended` (PSI, so markers appear instantly while typing). The marker builds the exact intent ID the runner uses, `<file relative to the intended root>::<feature titles and title joined by " > ">`, and runs it with `--id` (a feature uses the `file::Feature > ` prefix form `--id` already supports). Duplicate titles are already an error in Intended, so the ID is unambiguous. When the title or an enclosing feature title is not a string literal (intents made in a loop, template strings), that call gets no marker (my call: a wrong guess is worse than no icon); a file-level marker on the first line always runs the whole file. The run configuration producer (`LazyRunConfigurationProducer`) creates the configuration. The marker icon shows the last result (`TestStateStorage`).
- **Debug**: same command line plus `--inspect`, launched through the NodeJS plugin's debug runner so breakpoints work; `--inspect` already makes the run serial with no timeouts.
- **Version check**: no `intended` found, or a version below 0.1.2, gives a clear notification with the fix (`npm i -D intended@latest`).

### Tests

- CLI: reporter unit tests in the existing test suite: escaping, interleaved intents from two workers, retries/flaky, blocked/skipped/todo, run:error with and without file, comparison failures. An intent that pipes a real run through a TeamCity-format parser and checks the tree.
- Plugin: IntelliJ Platform test framework tests for the locator, the line-marker contributor (fixture files) and command-line building. One end-to-end run in a sandbox IDE (`runIde`) against `examples/` before release, checked by eye (pixel-level: icons, durations, nesting).

## Left to the builder

- Exact minimum IDE build and Kotlin version, given the Gradle plugin's support matrix at build time.
- Icon assets (reuse `packages/vscode/media/intended.svg`, adapted to JetBrains' 16px light/dark icon rules).
- Marketplace listing text and plugin ID (`com.intendedjs.intended` suggested), and whether to publish under the same vendor name as the VS Code extension (`MikeChau`).
- How the plugin knows the intended root (the directory `intended.config.*` sits in, else the nearest `package.json` that depends on `intended`), matching what the runner uses as `registry.root`; verify against `dsl.ts`.
- Whether the `intended` version bump to 0.1.2 ships the reporter alone or with other pending changes.
