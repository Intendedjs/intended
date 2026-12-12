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

For a JUnit report, invoke the runner directly so pnpm does not consume its `--reporter` options:

```sh
pnpm exec intended packages --exclude-tag e2e --reporter compact --reporter junit=reports/junit.xml
```

`check:packages` builds and packs `intended` and `@intendedjs/{http,playwright,codemod,mcp}` using pnpm. It installs those tarballs into a temporary consumer project outside the workspace, with package lifecycle scripts disabled. It checks:

- Every export, declaration entry and executable points to a file in the installed package, with README and license included.
- A consumer compiles against the installed declarations with strict TypeScript checking, including dependency declarations.
- The installed runner executes typed and CommonJS tests in both worker pools. The typed test exercises module mocks and an actual local HTTP request, and imports the Playwright, codemod and MCP integrations.
- The installed codemod CLI converts a Vitest test that passes under the installed runner.
- Both the standalone MCP executable and `intended mcp` complete a stdio handshake and run a test through the MCP protocol.

The temporary project and tarballs are removed after success or failure. The command needs network access to install declared runtime dependencies and TypeScript. It does not publish, create release tags, install Chromium or launch a browser. Run `pnpm e2e` separately for browser and editor coverage. Windows validation remains outstanding in the roadmap.

Use pnpm for packing and publishing: the package manifests use `publishConfig.exports` and `publishConfig.bin` to replace workspace source entries with compiled distribution entries. The artifact check exercises that exact packing path.

## Before the first publication

The npm account is `mchau01` and the organization is `intendedjs`; scoped packages use `@intendedjs`. Organization creation is complete. CLI authentication and publishing access still need verification in [the roadmap](ROADMAP.md#needs-a-human).

1. Run `npm login`, then verify that `npm whoami` reports `mchau01` and `npm org ls intendedjs` confirms the account's access.
2. Review the packed artifacts and complete the checks above from the exact revision being released.
3. Publish `intended` before packages that peer-depend on it, using pnpm and the public registry access required by their manifests. The unscoped package name is separate from the organization scope; a registry 404 alone does not guarantee that npm will accept a publication.
4. Record the released revision and version in an immutable release tag, and verify an installation from the registry in a clean project.

The local tarball check proves the artifacts work together. It does not prove npm account access, registry availability or the contents of a future registry publication. Marketplace publication is a separate workflow for `packages/vscode`.

## Before 1.0

Review the supported surface explicitly: package export maps and declarations, CLI commands and exit codes, configuration, intent execution and cleanup behavior, and the independently versioned event schema. Existing type, runtime, CLI and schema tests protect these contracts; the tarball check verifies consumers receive the tested implementation.

Keep unsupported migration cases and execution limits documented. Publish 0.x releases first, collect consumer feedback, and resolve API changes before promising 1.x compatibility. Follow the semantic versioning policy in [CONTRIBUTING](../CONTRIBUTING.md#versioning); passing the artifact check alone does not complete the 1.0 milestone.

## Publish the site

`intendedjs.com` is static files on Hostinger shared hosting; nothing runs on the server.

1. `pnpm --filter site build` writes the site to `site/dist/`, including the `.htaccess` files from `site/public/`: the site's 404 page, a redirect to `https://intendedjs.com`, and cache headers (pages revalidate on every visit, hashed files under `/_astro/` are cached for a year).
2. Replace the contents of `public_html` with the contents of `site/dist/`, hidden files included, so pages that were removed disappear too.
3. Once, in hPanel: turn on SSL for the domain before the first upload, or the redirect to https leads nowhere.

`pnpm --filter site e2e` checks the built site in a browser before you upload it.

## Publish the VS Code extension

Until Intended Pro is on sale, the Marketplace gets the free build from this repository. The Pro build replaces it later, from the private `intended-pro` repository, as an update to the same extension.

1. `pnpm --filter intended-vscode build`, then in `packages/vscode`: `vsce package --no-dependencies` (the bundle has no runtime dependencies, and vsce cannot read a pnpm workspace). It writes `intended-vscode-<version>.vsix`.
2. `pnpm --filter intended-vscode e2e` drives the built extension in VS Code 1.96 and stable.
3. VS Code Marketplace: on [the publisher page](https://marketplace.visualstudio.com/manage/publishers/intendedjs), upload the `.vsix` (New extension, then Visual Studio Code; later versions: Update). The publisher ID must match `publisher` in `package.json`.
4. Open VSX (Cursor, Windsurf, VSCodium): `npx ovsx publish intended-vscode-<version>.vsix -p <token>`, with a token from your [open-vsx.org](https://open-vsx.org) account. The first time, sign the publisher agreement there and run `npx ovsx create-namespace intendedjs -p <token>`.
