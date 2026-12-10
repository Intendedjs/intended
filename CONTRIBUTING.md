# Contributing

Thanks for helping. Everyone taking part agrees to the [code of conduct](CODE_OF_CONDUCT.md). Report security issues privately, as [SECURITY.md](SECURITY.md) describes, never in a public issue.

## Issues and pull requests

- **Bugs:** open an issue with the smallest reproduction you can. An intent file that fails is ideal.
- **Features:** open an issue first to agree on the shape, unless the change is small. It saves rewriting a pull request.
- **Pull requests:** one change per pull request, with intents that fail without it. CI must be green: type checks and tests on Linux, macOS and Windows with Node 22 and 24, plus the browser suites.
- By submitting a contribution you agree to license it under the project's [MIT license](LICENSE).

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
| `pnpm typecheck` | `tsc --noEmit` over every package, including the type-level tests in `packages/intended/test/types.test-d.ts`, then `astro check` for the docs site |
| `pnpm e2e` | Playwright suites for `examples/shop`, `site` and the HTML report, and the VS Code extension in real VS Code (downloaded on first run) |
| `pnpm --filter site dev` | The docs site with live reload. Its pages are the Markdown files in the repository (listed in `site/src/repo-docs.ts`), so edit those, not copies |
| `pnpm bench` | The synthetic benchmark |
| `pnpm build` | Compile every package to `dist/` for publishing |
| `pnpm check:packages` | Build and pack the five npm packages, install the tarballs outside the workspace, then check declarations, exports and installed CLIs |

Run one file or one intent with the CLI directly: `node packages/intended/src/cli.ts packages/intended/test/cli.intent.ts --grep bail`.

## Conventions

- Tests are intents. Prefer running the real CLI against a fixture project (`test/helpers.ts`: `aProject`, `runEvents`) over calling internals.
- Reporter output changes need golden updates: `UPDATE_GOLDEN=1 pnpm test`, then review the diff in `packages/intended/test/golden/`.
- Event shape changes need a schema update in `packages/intended/schema/events.v1.json`. Breaking changes need a new schema version.
- Use erasable TypeScript only: no `enum`, no parameter properties.
- The core package has zero runtime dependencies. Keep it that way.
- Record design decisions in `docs/adr/`.

## Versioning

Packages follow [semantic versioning](https://semver.org). Before 1.0, a minor version may contain breaking changes; they are called out in the release notes. The event schema is versioned on its own (`schema/events.v1.json`) and only changes compatibly within a version.

Before publishing, follow [the release checks](docs/releasing.md).
