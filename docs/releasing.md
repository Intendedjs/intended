# Release checks

The repository currently targets `0.1.0`. The roadmap's 1.0 milestone remains open until a 0.x release has been published and its public API reviewed against real consumer feedback.

## Verify the npm artifacts

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm check:packages
```

`check:packages` builds and packs `intended` and `@intendedjs/{http,playwright,codemod,mcp}` using pnpm. It installs those tarballs into a temporary consumer project outside the workspace, with package lifecycle scripts disabled. It checks:

- Every export, declaration entry and executable points to a file in the installed package, with README and license included.
- A consumer compiles against the installed declarations with strict TypeScript checking, including dependency declarations.
- The installed runner executes a typed test in both worker pools. That test exercises module mocks and an actual local HTTP request, and imports the Playwright, codemod and MCP integrations.
- The installed codemod CLI converts a Vitest test that passes under the installed runner.
- Both the standalone MCP executable and `intended mcp` complete a stdio handshake and run a test through the MCP protocol.

The temporary project and tarballs are removed after success or failure. The command needs network access to install declared runtime dependencies and TypeScript. It does not publish, create release tags, install Chromium or launch a browser. Run `pnpm e2e` separately for browser and editor coverage. Windows validation remains outstanding in the roadmap.

Use pnpm for packing and publishing: the package manifests use `publishConfig.exports` and `publishConfig.bin` to replace workspace source entries with compiled distribution entries. The artifact check exercises that exact packing path.

## Before the first publication

The npm organization and publisher access are still human-owned prerequisites in [the roadmap](ROADMAP.md#needs-a-human). Once available:

1. Review the packed artifacts and complete the checks above from the exact revision being released.
2. Publish `intended` before packages that peer-depend on it, using pnpm and the public registry access required by their manifests.
3. Record the released revision and version in an immutable release tag, and verify an installation from the registry in a clean project.

The local tarball check proves the artifacts work together. It does not prove npm account access, registry availability or the contents of a future registry publication. Marketplace publication is a separate workflow for `packages/vscode`.

## Before 1.0

Review the supported surface explicitly: package export maps and declarations, CLI commands and exit codes, configuration, intent execution and cleanup behavior, and the independently versioned event schema. Existing type, runtime, CLI and schema tests protect these contracts; the tarball check verifies consumers receive the tested implementation.

Keep unsupported migration cases and execution limits documented. Publish 0.x releases first, collect consumer feedback, and resolve API changes before promising 1.x compatibility. Follow the semantic versioning policy in [CONTRIBUTING](../CONTRIBUTING.md#versioning); passing the artifact check alone does not complete the 1.0 milestone.
