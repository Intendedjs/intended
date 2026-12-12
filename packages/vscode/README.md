# Intended for VS Code

Run, debug and measure the coverage of [Intended](https://intendedjs.com/) tests from VS Code's Testing view, and browse them in the Intended explorer.

## Get started

1. In your project, run `npm i -D intended` and `npx intended init` (see [Write your first intent](https://intendedjs.com/getting-started/)).
2. Open the project folder in VS Code. Your intents appear in the Testing view and in the Intended explorer in the activity bar.
3. Run, debug or measure coverage from either. A failure shows inline at the failing line and in the Inspector.

## The Intended explorer

The Intended icon in the activity bar opens three views. Runs started there also show in the Testing view, and the other way round.

- **Features.** Intents grouped by `feature()` instead of by file: a feature declared in several files is one node, and intents outside any feature sit under "No feature". Each intent shows its tags and last result, and opens its steps. Filter by a tag from the view's title bar, and run or debug any feature or intent from its row.
- **Steps.** Your shared `steps()` groups, each listed where it is defined with how many intents use it. Under each group, every intent that uses it shows how the group's steps went there. Run a group to run every intent that uses it.
- **Inspector.** The selected intent's last result: each step with its time, the failure with expected and received values (or a line diff for nested values), the context, metrics recorded with `t.metric`, files the run kept (screenshots, traces) and the command that reruns it. With nothing selected, it shows the latest failure. Click a step or a location to open it.

## Intended Pro

Everything in this extension is free. Intended Pro, coming soon as an update to this same extension, will add paid features on top: run history and flakiness, a trace viewer and AI help. See [intendedjs.com/pro](https://intendedjs.com/pro/).

Once you have a key, run **Intended: Enter License Key…** and paste it, or use the `...` menu of the Features view. The key is checked offline and kept in VS Code's secret storage on this machine. **Intended: License Status** shows who it is licensed to and until when, and **Intended: Remove License Key** removes it.

## The Testing view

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

Builds from this repository have no Pro features: `src/pro-features.ts` is a stub, which the published extension's build replaces with Intended Pro's code, handing it the `ProHost` in `src/pro-host.ts`. License keys are Ed25519-signed and checked against the public key in `src/license-key.ts`; `scripts/license.ts` issues them with the private key, which never belongs in this repository. The model (tree, results, coverage parsing) and the explorer's trees and Inspector page are tested on their own in `test/model.intent.ts` and `test/explorer.intent.ts` as part of `pnpm test`.
