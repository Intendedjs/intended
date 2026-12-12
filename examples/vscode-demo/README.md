# The VS Code example

Four shopping-cart intents to run, debug and inspect with the [Intended extension](../../packages/vscode/README.md), built from this repository.

## Run it

From the repository root:

```sh
pnpm install --frozen-lockfile
code examples/vscode-demo
```

1. Press **F5** and pick **Run Intended example in VS Code**. The launch task builds the extension, then opens an **Extension Development Host** on this folder with it loaded.
2. In that window, open **Testing** and click **Run All Tests**. All four intents pass, each step with its time.
3. Open the Intended icon in the activity bar: **Features** groups the intents under "Shopping cart", and **Inspector** shows the selected intent's steps, context and timings.

Node 22.18 or newer must be on `PATH`, or set the workspace's `intended.nodePath` to its absolute path.

## See a failure

Change the first assertion in `cart.intent.ts` from `toBe(1550)` to `toBe(1500)` and run again. The failing step is marked in the tree, the expected and received values show inline at the line, and the Inspector shows the failure with the context. Put `1550` back to make it pass.

## From the command line

```sh
pnpm --filter vscode-demo test
```

The extension's end-to-end suite (`pnpm --filter intended-vscode e2e`) runs this example in a real VS Code and checks its four results, context and timings.
