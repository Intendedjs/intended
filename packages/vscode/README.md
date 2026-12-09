# Intended for VS Code

Run, debug and measure the coverage of [Intended](https://github.com/intendedjs/intended#readme) tests from VS Code's Testing view.

- **Every step in the tree.** Folders, files, features and intents, down to each `given`, `when` and `then`, each linked to its line. A failure marks the exact step that failed. Reusable `steps()` groups nest their steps under the group, each with its own status, and steps and tests written in shared files open there.
- **Folders as on disk.** Intent files sit under their folders (`e2e` › `auth` › `login.intent.ts`). Run, debug or measure a folder to cover everything in it.
- **Failures where they happened.** The assertion message, an expected/actual diff and the failing line show inline in the editor. Console output is attached to the intent that wrote it.
- **Debugging that stops where you expect.** Debug runs one intent at a time in a single process with timeouts off, so a breakpoint in a step never times out.
- **Coverage in the editor.** Run with Coverage shows covered and uncovered lines, branches and functions, including source files no intent loads.
- **Snapshots.** A "Run and update snapshots" profile accepts changed snapshots, like `intended -u`.
- **Always current.** Adding, editing or deleting an intent file updates the tree. A file that fails to load shows its error in the tree.
- **Continuous run.** Turn on continuous run (the eye icon in the Testing view) and each save reruns the intents it affects, through `intended --watch`. Only the files that import what changed rerun.

## Requirements

- `intended` installed in the workspace folder (`npm i -D intended`).
- Node.js 22.18 or newer. The extension uses `node` on VS Code's `PATH`, or else the one your login shell finds, so Node from nvm, Homebrew, fnm or Volta works even when VS Code was opened from the Dock. Set `intended.nodePath` to pick a specific one.

The extension runs your project's own `intended` with its config. It is a view over the CLI, so results match what `npx intended` prints.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `intended.nodePath` | (empty) | Node.js executable used to run Intended. Empty: `node` on `PATH`, else your login shell's |

## How it works

| Action | Runs |
| --- | --- |
| Discover | `intended list --json` |
| Run | `intended --id <intent> … --reporter ndjson` |
| Debug | the same, under VS Code's Node debugger with `--inspect` (serial, no timeouts) |
| Coverage | the same with `--coverage`, then reads `.intended/coverage/lcov.info` |

## Development

```sh
pnpm --filter intended-vscode build   # bundle to dist/extension.cjs
pnpm --filter intended-vscode e2e     # drive the extension in real VS Code 1.96 (the minimum) and stable
```

The model (tree, results, coverage parsing) is tested on its own in `test/model.intent.ts` as part of `pnpm test`.
