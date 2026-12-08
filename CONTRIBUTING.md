# Contributing

## Setup

```sh
pnpm install
npx playwright install chromium   # for the E2E suites
```

Node 22.18 or newer is required. Sources run directly through Node's type stripping, so there is no build step during development.

## Everyday commands

| Command | What it does |
| --- | --- |
| `pnpm test` | The self-hosted suite: Intended testing itself, plus the MCP, HTTP and codemod packages |
| `pnpm typecheck` | `tsc --noEmit` over every package, including the type-level tests in `packages/intended/test/types.test-d.ts` |
| `pnpm e2e` | Playwright suites for `examples/shop` and `site` |
| `pnpm bench` | The synthetic benchmark |
| `pnpm build` | Compile every package to `dist/` for publishing |

Run one file or one intent with the CLI directly: `node packages/intended/src/cli.ts packages/intended/test/cli.intent.ts --grep bail`.

## Conventions

- Tests are intents. Prefer running the real CLI against a fixture project (`test/helpers.ts`: `aProject`, `runEvents`) over calling internals.
- Reporter output changes need golden updates: `UPDATE_GOLDEN=1 pnpm test`, then review the diff in `packages/intended/test/golden/`.
- Event shape changes need a schema update in `packages/intended/schema/events.v1.json`. Breaking changes need a new schema version.
- Use erasable TypeScript only: no `enum`, no parameter properties.
- The core package has zero runtime dependencies. Keep it that way.
- Record design decisions in `docs/adr/`.
