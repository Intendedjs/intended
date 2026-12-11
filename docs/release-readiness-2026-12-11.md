# Release readiness evaluation, 2026-12-11

What this repo does: Intended is a TypeScript test runner with HTTP, browser, migration and MCP packages, plus a VS Code extension and browser dashboard. This evaluation assumes local development and CI use, including parallel test execution, authenticated HTTP tests and installation from published packages. Scope is the public 0.1.0 packages and free extension in this checkout; separately hosted Cloud and Pro services are outside scope.

Candidate: `main`, HEAD `7806a6c`, including existing uncommitted changes. This is not yet an immutable release candidate. The evaluation changed no product code and did not publish or stage packages.

## Follow-up fixes

The original findings below describe the audit snapshot. Subsequent working-tree changes address the three coding issues:

- HTTP requests are restricted to the configured base origin before cookies or headers are attached. A real two-server regression checks hostname, port and scheme changes, protocol-relative URLs, layered credentials and permitted same-origin absolute URLs.
- CommonJS test entries use native `require` rather than Node 24's failing hooked dynamic-import path. Package type and Node's parser distinguish ambiguous JavaScript/TypeScript files without running them. Regression tests cover both pools, CommonJS extensions, untyped ESM with top-level await, and failing CommonJS dependencies whose side effects must run only once. Packed consumer checks now include CommonJS entries in both pools.
- The workflow invokes `pnpm exec intended` directly and requires the exact JUnit artifact to exist. The release instructions include the same command for local CI setup.

Follow-up verification: all 466 tests pass on macOS ARM64 under both Node 22.22.3 and Node 24.8.0. The corrected reporter command produces JUnit with 466 tests and zero failures. The final packed consumer checks pass on Node 22.22.3, including native CommonJS entry execution in both worker pools. Evidence: `/tmp/intended-fixes-{node22,node24,packages22}.log` and `/tmp/intended-fixes-junit.xml`.

The final changes also pass typechecking with zero site errors, warnings or hints, and all 40 browser/editor E2Es (Playwright 6, VS Code 4, shop 20, site 10). The extension bundle was rebuilt afterward to restore its normal verification key. Evidence: `/tmp/intended-fixes-{types,e2e}.log`.

The full CI matrix is deferred at the user's request until local CI is configured. Repository visibility, publication, Marketplace setup and the other operational prerequisites have not been changed.

## Must fix

1. **The HTTP client sends session cookies to another hostname** (`packages/http/src/index.ts:35`).
   - **What this is:** The service test helper saves response cookies and reuses them for later requests.
   - **Problem:** An absolute request URL can target another hostname, but line 40 attaches the entire shared cookie jar. A real two-server reproduction set a synthetic session cookie on `127.0.0.1`, requested `localhost` through the same client, and confirmed the second server received it. Cookie attributes are discarded at lines 47-50. A host-only cookie should remain on its originating host; see [MDN's Set-Cookie reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie).
   - **Fix:** Restrict this small client's requests to its base origin, or implement correct credential and cookie scoping when supporting other origins. Add a two-server regression test that verifies the destination receives no ambient credentials.
   - **If we skip it:** Tests that follow an external absolute URL can expose session credentials. This blocks public release of the HTTP package.

2. **Supported Node 24 fails CommonJS migration execution, and the platform matrix is incomplete** (`packages/codemod/test/suite-tables.intent.ts:71`, `.github/workflows/ci.yml:22`, `docs/ROADMAP.md:164`).
   - **What this is:** CI declares Ubuntu, macOS and Windows on Node 22 and 24; package engines declare Node >=22.18.
   - **Problem:** The full suite on Node 24.8.0 fails eight tests, with 443 passing. Converted CommonJS fixtures fail to load with errors such as `request for 'node:util' is from a module not been linked` and `request for './dsl.ts' is from a module not been linked`. This is an execution failure under the advertised Node >=22.18 range, not merely missing coverage. GitHub Actions is disabled; Windows, Linux and the exact minimum Node version were not tested.
   - **Fix:** Reproduce the CommonJS loader failure in isolation and correct the shared loading path, or explicitly narrow supported versions based on validated behavior. Enable CI and pass the supported matrix on the final candidate, including the minimum supported version.
   - **If we skip it:** Users on an advertised supported runtime can convert a test successfully and then fail to execute it. Unchecked platforms may contain additional failures.

3. **The public release would point users at a private repository** (`package.json` files, `SECURITY.md`, `docs/ROADMAP.md:170`).
   - **What this is:** Package metadata and support documents link to the Intended GitHub repository.
   - **Problem:** The GitHub API reports `private: true` and Actions `enabled: false`. Public source, issue and security links cannot be relied on by consumers in this state. Branch protection could not be configured on the current plan while private; the vulnerability-reporting API returned 404.
   - **Fix:** Before public launch, make the intended source/support destinations accessible, enable CI, and complete the documented security and branch protection setup. Verify the links as an unauthenticated visitor.
   - **If we skip it:** Consumers receive inaccessible support links and releases lack enforced CI checks. This does not prevent local testing or preparation of a staging artifact.

## Should fix

4. **The CI test command silently omits its JUnit report** (`.github/workflows/ci.yml:33`).
   - **What this is:** CI asks Intended to write machine-readable results for artifact upload.
   - **Problem:** `pnpm test --reporter ...` consumes the reporter option in pnpm rather than forwarding it to Intended. Reproducing the same command shape in `examples/vscode-demo` passed four tests but created no JUnit file. The upload step does not fail on a missing file.
   - **Fix:** Use `pnpm exec intended packages --exclude-tag e2e --reporter compact --reporter junit=reports/junit.xml` and make a missing report fail artifact upload. A direct `pnpm exec intended --reporter junit=...` reproduction produced the file successfully.
   - **If we skip it:** CI can look green while its advertised test report is absent.

5. **The tested checkout is not a recorded release revision** (`git status`).
   - **What this is:** The evaluation includes pending benchmark, documentation, extension and example work.
   - **Problem:** Thirteen tracked or untracked top-level entries were pending at audit start. HEAD alone cannot reproduce the candidate that passed these checks.
   - **Fix:** Review and commit the intended changes, run release gates on that revision, and record the release tag. Recheck changed paths if fixes alter the candidate.
   - **If we skip it:** A later package can differ from the implementation and documentation evaluated here.

6. **Release instructions lag the chosen staging workflow** (`docs/releasing.md:30`).
   - **What this is:** The first-publication instructions describe authentication and direct publication.
   - **Problem:** Authentication and organization ownership are now verified, but the document still calls them unverified. It also does not document the recently discussed npm staging path or its first-package public placeholder behavior.
   - **Fix:** Record the verified account state and document packing with pnpm, staging the resulting tarballs, inspecting them, and separately approving public publication. Explain that a new package's placeholder is public even when staged contents remain private. Verify current npm staging behavior against official documentation before executing it.
   - **If we skip it:** The release operator can mistake staging for a completely invisible reservation or publish directly by following stale instructions.

## Verification evidence

Fresh checks during this evaluation, on macOS ARM64 with Node 22.22.3:

| Check | Result |
| --- | --- |
| `pnpm test` | 451 passed |
| Full suite under Node 24.8.0 | 8 failed, 443 passed; CommonJS migration execution failures |
| `pnpm typecheck` | Passed, including site checks with zero errors, warnings or hints |
| `pnpm check:packages` | All five tarballs passed target and consumer checks; installed runner passed both worker pools; codemod and MCP CLIs passed |
| `pnpm e2e` | 40 passed: browser integration 6, VS Code 4, shop 20, site 10 |
| `pnpm --filter shop test` | 6 passed |
| `pnpm audit --prod --json` | Zero known production dependency vulnerabilities |
| `git diff --check` | Passed |
| Targeted secret scan | No matching private keys or npm/GitHub/Stripe live tokens in the scanned source, scripts, docs and example paths |
| npm account and organization | `mchau01`, owner of `intendedjs` |

Package verification builds the packages and installs packed compiled artifacts into a separate consumer project. The VS Code bundle was rebuilt after E2E testing to restore its normal license verification key.

The full packed-JS Radashi benchmark was rerun immediately before this evaluation: five timed runs after warmup, 780 tests, 154 Intended files. Medians were 869 ms for packed Intended default, 716 ms with two workers, and 879 ms for Vitest 5.1.2 without isolation. Workspace-source results were 935 ms and 749 ms respectively. These measurements show no new performance blocker in this workload; they are not a universal performance guarantee.

Local evidence logs are in `/tmp/intended-release-{unit,types,packages,e2e,shop,node24,node24-repro}.log`, `/tmp/intended-release-audit.json`, `/tmp/intended-radashi-packed.log`, and `/tmp/intended-audit-{junit,direct-junit}.log`. These temporary files are not release artifacts. The Node 24 result comes from the workspace suite; packed consumer checks were run under Node 22.22.3 only.

## Remaining roadmap items

The roadmap still includes Windows validation, npm publication, Marketplace/Open VSX publisher setup, domain and conduct email setup, public repository security settings, a recorded demo and real-project case study, a trademark check, and a later 1.0 stability milestone. npm authentication and organization ownership are complete, but publication itself is not.

Marketplace setup blocks an extension store launch, not npm package installation. Demo and case-study work are launch preparation. The 1.0 milestone is intentionally later than 0.1.0. Documented migration and framework limitations are not promises of complete automatic conversion and should remain explicit.

Verdict: The three coding findings have follow-up fixes. Public release remains pending the final CI matrix, public-repository setup and a recorded release candidate, plus the remaining operational prerequisites above.

Not checked: Every source line, Windows/Linux execution, the exact Node 22.18 minimum, external Cloud/Pro services, actual registry or Marketplace publication, exhaustive secret history, development-dependency vulnerabilities, or legal trademark clearance. Passing tests and a clean production advisory audit do not prove the absence of other defects.
