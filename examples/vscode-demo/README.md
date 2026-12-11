# VS Code tests in the browser dashboard

Run the four shopping-cart tests from the Intended VS Code extension. A small demo companion extension captures that exact run's events and invokes the existing Intended Cloud uploader. Refresh the browser dashboard to see the counts, outcomes, durations and per-intent history. The tests are not rerun in a terminal to populate the dashboard.

## Setup

This development example uses sibling checkouts:

```text
projects/
  intendedjs/       # this repository
  intended-cloud/   # private Cloud dashboard and uploader
```

Start Intended Cloud using [its local setup](../../../intended-cloud/apps/web/README.md). Sign in to the dashboard, choose a project, and create an upload token under that project's **Settings**. Use a project your dashboard account can access.

From this repository's root:

```sh
pnpm install --frozen-lockfile
mkdir -p examples/vscode-demo/.intended
cp examples/vscode-demo/cloud.env.example examples/vscode-demo/.intended/cloud.env
chmod 600 examples/vscode-demo/.intended/cloud.env
code examples/vscode-demo
```

Edit `.intended/cloud.env` with your Cloud URL and upload token. That directory is gitignored. Keep credentials there, never in `launch.json` or a test file. On Windows, restrict access to that file using the filesystem's security settings instead of `chmod`.

## Run in VS Code and see the stats in your browser

1. In the example's VS Code window, press **F5** and select **Run Intended example in VS Code** if prompted. The launch task builds the local extension, then opens an **Extension Development Host** with Intended and the demo's Cloud companion extension.
2. In that new window, open **Testing** and click **Run All Tests**. All four shopping-cart intents pass.
3. Open **Output → Intended Cloud demo**. Wait for `Uploaded <run id>: 4 passed, 0 failed (4 total)`.
4. Open your browser dashboard at `http://localhost:3000`, select the project whose token you configured, and refresh **Runs**. Open the newest run to see its four results and timings. The run id matches the upload message in VS Code.
5. Check the project's slowest-intent view and each intent's history. Those statistics use the project's default branch, so set it to the branch this checkout is on (`main` here). Run again from VS Code to add another sample.

The launch configuration points to the sibling uploader and the ignored credential file. Adjust `INTENDED_CLOUD_UPLOADER` and `INTENDED_CLOUD_ENV` there if your directories differ. Node 22.18 or newer must be on PATH; alternatively set the example workspace's `intended.nodePath` to its absolute path.

No Marketplace installation or Pro license is needed. Missing Cloud configuration disables upload while allowing tests to run. Upload failures appear in the demo output channel and do not change the test outcome. A single run per workspace should be active at a time in this demo.

## See a failure and fix it

Change the first assertion in `cart.intent.ts` from `toBe(1550)` to `toBe(1500)` and rerun from VS Code. Once the upload completes, refresh the dashboard: the new run has three passing intents and one failure. Open the failing result to see its expected and actual values and step details. Restore `1550` and rerun to add a passing result to its history.

The VS Code Testing view and Intended Inspector also show these results locally.

## What the demo sends

Only events from runs started through the extension: intent ids and source locations, step titles, statuses, durations, logs, and failure details/context when present. The token determines the destination Cloud project. Attached files are not uploaded by this demo (`--no-artifacts`). Event files and the latest upload receipt stay under `.intended/cloud` for inspection. These are real run events, not fabricated dashboard fixtures.

## Verification

The normal extension E2E suite runs the example with Cloud disabled. To additionally exercise the real uploader and dashboard ingestion with your local configuration:

```sh
INTENDED_CLOUD_ENV="$PWD/examples/vscode-demo/.intended/cloud.env" \
INTENDED_CLOUD_UPLOADER="$PWD/../intended-cloud/packages/uploader/src/bin.ts" \
pnpm --filter intended-vscode e2e --grep 'VS Code example'
```

This opens a real VS Code extension host, runs the example through Intended, checks its four results, context and timings, and waits for the companion's upload to succeed. The configured project retains that demo run.

For a local CLI run without a Cloud upload:

```sh
pnpm --filter vscode-demo test
```
