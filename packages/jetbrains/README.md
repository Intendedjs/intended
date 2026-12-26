# Intended for JetBrains IDEs

Run and debug [Intended](https://intendedjs.com/) tests from WebStorm, IntelliJ IDEA Ultimate and the other JetBrains IDEs with JavaScript support. The test tree goes down to each `given`, `when` and `then` step.

![The test tree after a run, with a failing step selected](media/test-tree.png)

## Get started

1. In your project, run `npm i -D intended` and `npx intended init` (see [Write your first intent](https://intendedjs.com/getting-started/)).
2. Install the plugin from the [JetBrains Marketplace](https://plugins.jetbrains.com/plugin/37393-intended), or search for "Intended" in **Settings › Plugins › Marketplace**.
3. Open an intent file. Click the run icon next to an `intent(...)`, a `feature(...)` or on the first line to run the whole file.

## Features

- **Gutter icons.** Every `intent(...)`, `intent.only/skip/todo(...)` and `feature(...)` with a plain string title gets a run icon showing its last result. The icon on the first line runs the whole file. Right-click inside an intent to run it from the context menu.
- **Every step in the tree.** Files, features and intents, down to each step. A failure marks the exact step that failed, with its message, an expected/actual diff and a clickable stack. Console output is attached to the intent that wrote it.
- **Navigation.** Double-click any node to open its line.
- **Rerun failed.** The toolbar's Rerun Failed Tests reruns only the intents that failed, by their exact IDs.
- **Debugging.** Debug runs one intent at a time in a single process with timeouts off, so a breakpoint in a step never times out.
- **Run configurations.** An "Intended" configuration runs all intents, one file or a list of intent IDs, with any extra CLI arguments (`--tag smoke`, `--seed 42`).

Intents whose titles are built at runtime (template literals, `intent.each`) have no gutter icon. Run them with their file.

## Requirements

- `intended` 0.1.2 or newer, installed in the project (`npm i -D intended`). The plugin runs the project's own copy.
- A JetBrains IDE 2024.3 or newer with the JavaScript and Node.js plugins (WebStorm, IntelliJ IDEA Ultimate, PhpStorm, PyCharm Professional, GoLand, Rider, RubyMine).
- Node.js 22.18 or newer, set as the project's Node interpreter (**Settings › Languages & Frameworks › Node.js**).

## How it works

The plugin runs `intended run --reporter teamcity` and feeds its output to the IDE's test runner. The same reporter works on TeamCity CI.

## Build from source

Needs JDK 21.

```sh
./gradlew test          # plugin tests
./gradlew buildPlugin   # build/distributions/intended-jetbrains-<version>.zip
./gradlew runWebStorm -PsandboxProject=/path/to/project   # a sandbox WebStorm with the plugin
```
