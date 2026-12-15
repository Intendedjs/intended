# JetBrains Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run and debug Intended intents from JetBrains IDEs with a native file > feature > intent > step test tree, built on a new `intended --reporter teamcity`.

**Architecture:** The CLI gains a TeamCity service-message reporter (plus additive `loc`/`features` fields on two events). A thin Kotlin plugin runs the CLI and hands stdout to the IDE's SMTestRunner; PSI gutter markers build exact intent IDs; debugging goes through the bundled NodeJS plugin.

**Tech Stack:** TypeScript (Node >= 22.18, the repo's own `intended` test runner); Kotlin, Gradle, IntelliJ Platform Gradle Plugin 2.x, JDK 21, bundled `JavaScript` + `NodeJS` plugins.

**Spec:** `docs/superpowers/specs/2026-12-14-jetbrains-plugin-design.md`

## Global Constraints

- Never use the em dash character anywhere (code, comments, docs, messages). Use `-`.
- Never run Prettier or any formatter; match the surrounding style by hand.
- Never edit CHANGELOG.md or auto-generated files.
- Commit messages carry no agent co-author line.
- Event changes are additive and stay `v: 1`; `schema/events.v1.json` must accept them (`additionalProperties: false` today).
- Plugin requires `intended` >= 0.1.2; older or missing gives a notification with `npm i -D intended@latest`.
- Plugin targets IDE 2024.3+, depends on bundled `JavaScript` and `NodeJS`; Kotlin package `com.intendedjs.intended`, plugin ID `com.intendedjs.intended`.
- Child process env for the CLI: `CI=` (empty), `NO_COLOR=1`, `FORCE_COLOR=0`.
- No GitHub Actions workflow for the plugin.
- Test commands: CLI tests `pnpm test` from the repo root (or `node packages/intended/src/cli.ts packages/intended/test/<file>`); plugin tests `./gradlew test` in `packages/jetbrains`.

## Review Focus

1. Two intents from different workers interleave; every step must land under its own intent (test in Task 2).
2. Titles containing `'`, `|`, `[`, `]`, newlines and non-ASCII must survive the round trip into the tree and back into `--id` (Tasks 2 and 5).
3. A file that throws at import shows as a failed node under that file, not a silent empty tree (Task 2).
4. Gutter marker `--id` must equal the runner's ID for intents nested in features, including the `.each` case where it must produce no marker (Task 5).
5. The marker's status icon URL must match the reporter's `locationHint` exactly (line and column from the runner's stack-based `loc`), or icons never update (Task 5).

---

### Task 0: Prerequisites (user-confirmed installs)

- [ ] **Step 1:** Ask the user before installing anything. Then install JDK 21 (`brew install --cask temurin@21`) and confirm `/usr/libexec/java_home -v 21` prints a path.
- [ ] **Step 2:** Confirm a WebStorm or IntelliJ IDEA Ultimate 2024.3+ is available through Toolbox for manual checks (the sandbox IDE downloads on its own; this is only for comparison).

### Task 1: `loc` and `features` on events

**Files:**
- Modify: `packages/intended/src/events.ts` (the `intent:start` and `step:end` members of `RunEvent`)
- Modify: `packages/intended/src/execute.ts:70` (intent:start emit), `:183-194` (step:end emit)
- Modify: `packages/intended/schema/events.v1.json` (both event objects)
- Test: `packages/intended/test/reporters.intent.ts` (new feature `Event locations`)

**Interfaces:**
- Produces: `intent:start` gains `loc?: string` (`file:line:col`, same as `intent:end.loc`) and `features?: string[]` (enclosing feature titles, outermost first, omitted when empty). `step:end` gains `loc?: string` (the step's `loc` from its definition, when known). `worker.ts:298` (crash path) stays without them.

- [ ] **Step 1: Write the failing test** in a new `feature('Event locations', ...)`, using `runEvents(dir)` on the `basic` fixture:
  - `intent:start` for every intent has `loc` matching `/^[\w./-]+\.intent\.ts:\d+:\d+$/` and equal to the same intent's `intent:end.loc`.
  - every `step:end` with a known step has `loc` matching the same pattern.
  - an intent inside a `feature` has `features` equal to its feature titles; one outside has no `features` key.
  If `basic` has no feature, use the `selection` fixture or add a feature to a new fixture created in Task 2 and order accordingly.
- [ ] **Step 2: Run** `node packages/intended/src/cli.ts packages/intended/test/reporters.intent.ts --grep "Event locations"`. Expected: FAIL (`loc` undefined).
- [ ] **Step 3: Implement** the type change, both emits (`def.loc`, `def.features` when non-empty, `s.loc` when set), and the schema properties (`loc: {type: string}`, `features: {type: array, items: {type: string}}`, not required).
- [ ] **Step 4: Run** the test above plus `test/schema.intent.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(events): loc on intent:start and step:end, features on intent:start`.

### Task 2: `--reporter teamcity`

**Files:**
- Create: `packages/intended/src/teamcity.ts`
- Modify: `packages/intended/src/reporters.ts:215` (add `teamcity` to `REPORTERS`)
- Modify: `packages/intended/src/cli.ts:54` (help text), `:258` comment and the stdout-ownership check so teamcity owns stdout like ndjson/junit
- Modify: `docs/cli.md` (reporter list and a short "JetBrains / TeamCity" paragraph)
- Create: `packages/intended/test/fixtures/teamcity/` (fixture project)
- Create: `packages/intended/test/teamcity.intent.ts`
- Create: `packages/intended/test/golden/teamcity.txt` (written by the first golden run)

**Interfaces:**
- Consumes: Task 1 event fields.
- Produces: `export function teamcity(o: ReporterOptions): Reporter` and `export function tcEscape(s: string): string` in `teamcity.ts`. Output contract (the plugin relies on it):
  - first lines: `##teamcity[testingStarted]`, `##teamcity[testCount count='<total>']`, `##teamcity[intendedVersion version='<run:start.intendedVersion>']` (custom message; SMTestRunner ignores it).
  - file suite: `testSuiteStarted name='<file>' nodeId='<file>' parentNodeId='0' locationHint='intended://<file>:1:1'`.
  - feature suite (lazily, per distinct feature path): `nodeId='<file>::F1 > F2 > '` (the `--id` prefix form), parent is the outer feature or the file, `locationHint` of the first intent in it.
  - intent: `testSuiteStarted name='<title>' nodeId='<intent id>' parentNodeId=<feature or file> locationHint='intended://<loc>' metainfo='<intent id>'`.
  - steps (buffered per intent and emitted at its final `intent:end`, see retries below): `testStarted name='<keyword> <title>' nodeId='<id>::step:<index>' parentNodeId='<intent id>' locationHint='intended://<step loc or intent loc>' metainfo='<intent id>'`, then one of `testFinished duration=` / `testFailed message= details=` (+ `type='comparisonFailure' expected= actual=` when the error has both) followed by `testFinished` / `testIgnored message=`.
  - retries: SMTestRunner cannot reopen a node, so the reporter buffers `step:end` events per intent. `intent:start` with `attempt > 1` does not reopen the suite; `intent:end` with `final: false` discards the buffer; the final `intent:end` emits the buffered steps, then closes the intent. (Steps therefore appear when their intent ends; my call, simpler and always correct.)
  - `intent:end` final: failed/timeout/crashed with an error no step carries (compare `message`) adds a child `testStarted name='(intent)' ...` + `testFailed` + `testFinished`; flaky adds `testStdOut out='flaky: passed on attempt <n>'` on the intent; then `testSuiteFinished`.
  - status mapping: passed/flaky finish; failed/timeout/crashed fail; skipped/todo/blocked are `testIgnored` with message `skipped` / `todo` / `blocked by an earlier step`. An intent with mode skip/todo and no steps gets one ignored child `(intent)`.
  - `log` with `id`: `testStdOut`/`testStdErr name=<intent title> nodeId=<id> out=<text>`; without `id`: written as plain text.
  - `run:error`: under the file's suite when `file` is set (opening it if needed), else at root: an `(error)` test that fails with `message` and `stack`.
  - `run:end`: close open feature and file suites (innermost first), then `testingFinished`.
  - escaping per TeamCity: `|`->`||`, `'`->`|'`, `\n`->`|n`, `\r`->`|r`, `[`->`|[`, `]`->`|]`, U+0085->`|x`, U+2028->`|l`, U+2029->`|p`.

- [ ] **Step 1: Create the fixture** `test/fixtures/teamcity/` with its own `intended.config.ts` like other fixtures and:
  - `cart.intent.ts`: a `feature('Cart', ...)` containing a nested `feature('Discounts', ...)` with one passing intent and one failing on `expect(1).toBe(2)` (comparison); outside the features, an intent titled `quotes ' pipes | [brackets]` that passes; one `intent.skip`, one `intent.todo`; one intent whose `given` throws so later steps are blocked; one that logs `hello from cart` with `console.log`.
  - `slow.intent.ts`: two intents that each `await` a 50ms delay in a step, so with `--workers 2 --isolation intent` their events interleave.
  - `broken.intent.ts`: `throw new Error('boom at import')` at top level.
- [ ] **Step 2: Write failing tests** in `test/teamcity.intent.ts`. Add a local `parseTc(stdout): { name: string; attrs: Record<string,string> }[]` that reads `##teamcity[name k='v' ...]` lines and unescapes values. Intents:
  - `tcEscape` round-trips `quotes ' pipes | [brackets]\nline x` through `parseTc`'s unescape.
  - every `parentNodeId` other than `0` names a node started earlier and not yet finished.
  - with `--workers 2 --isolation intent` on `slow.intent.ts`: each step node's `parentNodeId` equals the intent ID whose prefix its own nodeId carries, and the two intents' messages interleave (at least one intent suite starts before the other finishes).
  - the comparison failure has `type='comparisonFailure'`, `expected='2'`, `actual='1'`.
  - skip, todo and blocked show `testIgnored` with messages `skipped`, `todo`, `blocked by an earlier step`.
  - the import error yields a failed `(error)` node whose parent is `broken.intent.ts` and whose message contains `boom at import`.
  - the quoted-title intent's `name` after unescape equals `quotes ' pipes | [brackets]`.
  - `hello from cart` arrives as `testStdOut` on that intent's nodeId.
  - `--retries 1` on the existing `flaky` fixture: exactly one set of step nodes per intent, and the flaky intent has the `flaky: passed on attempt 2` stdout.
  - `testCount count` equals `run:end.total` from an ndjson run of the same fixture, and the `intendedVersion` message equals `package.json` version.
  - Add `{ reporter: 'teamcity', file: 'teamcity.txt' }` to the golden list in `test/reporters.intent.ts`, normalizing `duration='\d+'` to `duration='N'` in addition to `normalize`.
- [ ] **Step 3: Run** `node packages/intended/src/cli.ts packages/intended/test/teamcity.intent.ts`. Expected: FAIL (unknown reporter "teamcity").
- [ ] **Step 4: Implement** `teamcity.ts`, register it, update help, stdout ownership and `docs/cli.md`.
- [ ] **Step 5: Run** the teamcity tests, then `pnpm test` and `pnpm typecheck` from the root. Expected: all PASS, no new type errors. Inspect `golden/teamcity.txt` by eye once.
- [ ] **Step 6: Commit** `feat(reporters): teamcity reporter for JetBrains IDEs and TeamCity CI`.

### Task 3: Plugin skeleton, run configuration, CLI discovery

**Files:**
- Create: `packages/jetbrains/settings.gradle.kts`, `build.gradle.kts`, `gradle.properties`, `gradle/wrapper/*`, `gradlew`, `.gitignore` (`.gradle/`, `build/`, `.intellijPlatform/`)
- Create: `packages/jetbrains/src/main/resources/META-INF/plugin.xml`, `META-INF/pluginIcon.svg`, `icons/intended.svg` (16px, from `packages/vscode/media/intended.svg`)
- Create: `src/main/kotlin/com/intendedjs/intended/IntendedCli.kt`, `run/IntendedConfigurationType.kt`, `run/IntendedRunConfiguration.kt`, `run/IntendedSettingsEditor.kt`, `run/IntendedCommandLine.kt`
- Test: `src/test/kotlin/com/intendedjs/intended/IntendedCliTest.kt`, `run/IntendedCommandLineTest.kt`
- Modify: `pnpm-workspace.yaml` only if `packages/*` would pick up `packages/jetbrains` (it has no `package.json`, so it should not; verify `pnpm -r ls` is unchanged)

**Interfaces:**
- Produces:
  - `data class CliInfo(val cli: Path, val version: String)`; `object IntendedCli { fun find(root: Path): CliInfo?; fun isSupported(version: String): Boolean }` - resolves `node_modules/intended/package.json` walking up from `root`, reads `bin` (string or `bin.intended`), supported means >= 0.1.2 (semver compare, prerelease of 0.1.2 not supported).
  - `enum class Scope { ALL, FILE, IDS }`; run configuration options: `workingDir: String`, `interpreterRef: String` (NodeJsInterpreterRef reference name), `scope: Scope`, `file: String`, `ids: List<String>`, `extraArgs: String`.
  - `object IntendedCommandLine { fun args(cli: Path, options: IntendedRunOptions, debug: Boolean): List<String> }` returns `[cli, "run", ...selection, ...extraArgs, "--reporter", "teamcity"]` plus `"--inspect"` when debug; selection is `[]`, `[file]`, or `["--id", id]` per id; `extraArgs` split with `ParametersListUtil.parse`.
- Gradle: `org.jetbrains.intellij.platform` 2.x, `intellijPlatform { webstorm("2024.3") ; bundledPlugin("JavaScript"); bundledPlugin("NodeJS") }`, `sinceBuild = "243"`, Kotlin JVM toolchain 21.

- [ ] **Step 1: Write failing tests**: `IntendedCliTest` with temp dirs: finds the CLI from a nested subdirectory; `bin` as string and as object; returns null without `node_modules/intended`; `isSupported("0.1.1") == false`, `("0.1.2") == true`, `("0.2.0") == true`, `("0.1.2-beta.1") == false`. `IntendedCommandLineTest`: the three scopes produce the argument lists above; an id containing spaces and `'` is a single argument; `debug = true` adds `--inspect`; `extraArgs = "--retries 2 --tag 'a b'"` becomes `["--retries","2","--tag","a b"]`.
- [ ] **Step 2: Run** `./gradlew test`. Expected: FAIL (compile errors: classes missing).
- [ ] **Step 3: Implement** the Gradle build (generate the wrapper with a one-off Gradle download, `gradle wrapper --gradle-version <latest 8.x>`), `plugin.xml` (`<depends>JavaScript</depends>`, `<depends>NodeJS</depends>`, `configurationType` extension), `IntendedCli`, `IntendedCommandLine`, the configuration type/factory, the run configuration with `readExternal`/`writeExternal` via its options class, and a settings editor (working dir field, `NodeJsInterpreterField`, scope combo, file field, ids text area one per line, extra args).
- [ ] **Step 4: Run** `./gradlew test buildPlugin`. Expected: PASS, a zip under `build/distributions/`.
- [ ] **Step 5: Commit** `feat(jetbrains): plugin skeleton, run configuration and CLI discovery`.

### Task 4: Running, test tree, navigation, rerun failed

**Files:**
- Create: `run/IntendedRunState.kt`, `run/IntendedConsoleProperties.kt`, `run/IntendedTestLocator.kt`, `run/IntendedRerunFailedTestsAction.kt`, `run/IntendedNotifications.kt`
- Modify: `run/IntendedRunConfiguration.kt` (`getState` returns `IntendedRunState`), `plugin.xml` (notification group `Intended`)
- Test: `src/test/kotlin/com/intendedjs/intended/run/IntendedTestLocatorTest.kt` (BasePlatformTestCase), `run/IntendedRerunFailedTestsActionTest.kt`

**Interfaces:**
- Consumes: Task 3 `IntendedCli`, `IntendedCommandLine.args`, Task 2 output contract.
- Produces:
  - `class IntendedTestLocator(baseDir: Path) : SMTestLocator` - protocol `intended`, path `file:line:col`, resolves to the PSI element at that offset (1-based line and column) in the file under `baseDir`; unknown file gives an empty list.
  - `class IntendedConsoleProperties(config, executor) : SMTRunnerConsoleProperties(config, "Intended", executor)` with `getTestLocator()` = `IntendedTestLocator(workingDir)`, `isIdBasedTestTree = true`, `createRerunFailedTestsAction(...)`.
  - `fun failedIntentIds(roots: List<SMTestProxy>): List<String>` (in the rerun action file): distinct `metainfo` of failed leaf proxies, in tree order.
  - `IntendedRunState.execute`: if `IntendedCli.find` is null or unsupported, notify (`Intended not found in <dir>` / `Intended <v> is too old for this plugin; run npm i -D intended@latest`) and return null; otherwise build a `GeneralCommandLine` with the interpreter from `NodeJsInterpreterRef.resolve(project)`, the args, the working dir and the Global Constraints env, start an `OSProcessHandler`/`KillableColoredProcessHandler`, and attach `SMTestRunnerConnectionUtil.createAndAttachConsole("Intended", handler, properties)`.
  - The `intendedVersion` service message is ignored by SMTestRunner by default; it is only used for logging, no handling needed.

- [ ] **Step 1: Write failing tests**: locator resolves `intended://src/a.intent.ts:3:1` (fixture file in the test project) to an element on line 3; a missing file returns empty. `failedIntentIds` over a hand-built proxy tree (a failed step under intent A, a passed step under B, a failed `(intent)` under C, two failed steps under A) returns `[A, C]`.
- [ ] **Step 2: Run** `./gradlew test`. Expected: FAIL (classes missing).
- [ ] **Step 3: Implement** the run state, console properties, locator, rerun action (sets `Scope.IDS` with `failedIntentIds` on a copy of the configuration) and notifications.
- [ ] **Step 4: Run** `./gradlew test`. Expected: PASS.
- [ ] **Step 5: Manual check** with `./gradlew runIde` opening `examples/` (or the `teamcity` fixture after `npm link`/a local `file:` install of `packages/intended`): create an Intended configuration, run all. Check by eye: file > feature > intent > step nesting, durations, the failing comparison opens a diff on "Click to see difference", F4 on a step jumps to its line, Rerun Failed runs only failed intents, an old `intended` (0.1.1) shows the notification. Fix anything that looks off.
- [ ] **Step 6: Commit** `feat(jetbrains): test tree, navigation and rerun failed`.

### Task 5: Gutter markers and configuration producer

**Files:**
- Create: `gutter/IntentPsi.kt`, `gutter/IntendedRunLineMarkerContributor.kt`, `run/IntendedRunConfigurationProducer.kt`
- Modify: `plugin.xml` (`runLineMarkerContributor language="JavaScript"` and `TypeScript`, `runConfigurationProducer`)
- Test: `src/test/kotlin/com/intendedjs/intended/gutter/IntentPsiTest.kt`, `gutter/IntendedRunLineMarkerContributorTest.kt`

**Interfaces:**
- Consumes: Task 3 options, Task 4 run state; Task 2 nodeId/locationHint formats.
- Produces:
  - `sealed interface Target { data class File(val path: String) : Target; data class Ids(val ids: List<String>, val url: String) : Target }`
  - `object IntentPsi { fun targetAt(element: PsiElement, root: Path): Target? }` - for the leaf identifier of a call whose callee is `intent` or `feature` imported from `intended` (including `intent.only`, `intent.skip`): builds `<file relative to root, posix>::<feature titles> > <title>` for intents and `<file>::<feature titles> > ` for features; returns null when any title in the chain is not a plain string literal or when the call is `intent.each(...)(...)`. File-level target for the first leaf of the file when it is a `*.intent.{ts,mts,cts,js,mjs,cjs}`. `url` is `intended://<file>:<line>:<col>` with line/col of the callee identifier's start, which is what the runner's stack frame reports for `intent(`; verify against a real `intent:start.loc` during the manual check and adjust if they differ.
  - `root` is the directory containing `node_modules/intended` found by `IntendedCli.find` (the runner's root); if the runner uses the config directory instead, match the runner (check `registry.root` in `packages/intended/src/dsl.ts`).
  - Marker icon: `getTestStateIcon(url, project, isClass = false)`; actions: `ExecutorAction.getActions(0)` (Run, Debug, ...).
  - Producer fills `Scope.IDS` (or `Scope.FILE`), the working dir and a name: the intent title, `Feature > ` path for features, the file name for files.

- [ ] **Step 1: Write failing tests** (`IntentPsiTest`, fixture TS file with `import { intent, feature } from 'intended'`):
  - top-level `intent('adds two')` -> `Ids(["a.intent.ts::adds two"])`.
  - inside `feature('Cart', () => feature('Discounts', () => intent('ten percent')))` -> `a.intent.ts::Cart > Discounts > ten percent`; the inner `feature` -> `a.intent.ts::Cart > Discounts > `.
  - title with `' | [ ]` and a non-ASCII char is preserved exactly.
  - template-literal title with an expression, `intent.each([...])('x $n')`, and an `intent` imported from another module each give null.
  - a file in `test/sub/` relative to root gives `test/sub/a.intent.ts::...`.
  - `IntendedRunLineMarkerContributorTest`: the fixture has exactly one marker per intent/feature call plus the file marker, and none on a plain function named `intent` not imported from `intended`.
- [ ] **Step 2: Run** `./gradlew test`. Expected: FAIL.
- [ ] **Step 3: Implement** `IntentPsi`, the contributor and the producer (`LazyRunConfigurationProducer`, `isConfigurationFromContext` compares scope, file and ids).
- [ ] **Step 4: Run** `./gradlew test`. Expected: PASS.
- [ ] **Step 5: Manual check** in `runIde`: click the gutter on an intent inside two features, on a feature, and on the file line; each runs exactly that selection; the marker turns red/green after the run (proves the url match from Review Focus 5).
- [ ] **Step 6: Commit** `feat(jetbrains): gutter run markers with exact intent IDs`.

### Task 6: Debug

**Files:**
- Modify: `run/IntendedRunState.kt` (implement the NodeJS plugin's debuggable state, `NodeLocalDebuggableRunProfileStateSync` or its current equivalent in 2024.3)
- Possibly modify: `packages/intended/src/api.ts:231-232` and its test, see Step 2
- Test: manual (debugger integration is not unit-testable here); `IntendedCommandLineTest` already covers `--inspect`.

**Interfaces:**
- Consumes: `IntendedCommandLine.args(..., debug = true)`.
- Produces: Debug from the gutter or the configuration stops at a breakpoint in an intent file's step body and in a source file it calls, with the test tree still filling in.

- [ ] **Step 1: Spike** in `runIde`: debug one intent of `examples/` with a breakpoint in a step. The IDE's configurator adds its own `--inspect-brk=<port>` to the Node args and may set `NODE_OPTIONS` for child processes; intended's `--inspect` starts a worker process with its own `--inspect` unless `VSCODE_INSPECTOR_OPTIONS` is set (`api.ts:231`).
- [ ] **Step 2: Decide by result:**
  - breakpoint hits with no clash: done.
  - clash (two inspectors, `address already in use`, or the worker is not attached): generalize the check in `api.ts` to skip the worker's own `--inspect` when `NODE_OPTIONS` already contains `--inspect` or `--require` of the IDE's debug bootstrap, add an intent in `packages/intended/test/` asserting the worker args with each env, and bump nothing (release is separate). Re-run the spike.
- [ ] **Step 3: Manual check**: breakpoint in a step and in a source file both hit; Step Over works; stopping the debug session ends the run and leaves the tree consistent (running nodes marked terminated).
- [ ] **Step 4: Commit** `feat(jetbrains): debug intents with the Node.js debugger` (plus the intended change if Step 2 needed it, as its own commit `fix(debug): respect an IDE-attached inspector`).

### Task 7: Docs and release prep

**Files:**
- Create: `packages/jetbrains/README.md` (install, requirements: intended >= 0.1.2, IDE 2024.3+; features with one screenshot of the tree; how to build: `./gradlew buildPlugin`, `./gradlew runIde`)
- Create: `packages/jetbrains/src/main/resources/META-INF/plugin.xml` `<description>` and `<change-notes>` filled in (description mirrors the VS Code one, adapted)
- Modify: `README.md` (root) editor section: one line linking the JetBrains plugin next to the VS Code one

- [ ] **Step 1:** Write the docs. Take the screenshot from `runIde` on the `teamcity` fixture.
- [ ] **Step 2:** Run `./gradlew verifyPlugin buildPlugin` (Plugin Verifier against 2024.3 and the latest release). Expected: no compatibility problems; fix any deprecated or internal API it reports.
- [ ] **Step 3:** Run `pnpm test`, `pnpm typecheck` at the root and `./gradlew test` once more. Expected: all PASS.
- [ ] **Step 4: Commit** `docs(jetbrains): README and listing text`. Publishing `intended` 0.1.2 and the Marketplace upload are done with the user, not in this plan.
