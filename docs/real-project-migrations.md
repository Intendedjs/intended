# Real-project migration proof

Run `pnpm check:migrations` for selected module-mocking suites, and `pnpm bench:realworld --runs 5` for the three benchmark projects. Both clone pinned upstream commits into ignored `bench/.cache` directories. They install dependencies with lifecycle scripts disabled. The migration check installs its pinned tools from `bench/migration-deps/package-lock.json`; it does not install either application's full dependency tree.

Each original suite runs before conversion. Passing-test counts must match after conversion, with no converted failures or skipped tests in the migration check. Assertions and expected values stay intact, apart from adapting spy call records. These checks cover selected suites, not entire application migrations. They require Git, npm, pnpm and Node 22.18 or newer.

| Project and pinned commit | Selected suite | Original and Intended |
| --- | --- | ---: |
| [Cosmiconfig](https://github.com/cosmiconfig/cosmiconfig/tree/0448bbc92817851bd99b05a7b6b25115bd3a15e6) | `test/index.test.ts` | 14 passed |
| [Autosteer](https://github.com/notch-ai/autosteer/tree/7876658fa8a8ed32e2c2669cb65fb4cbc11c50f1) | `src/main/ipc/utils/__tests__/handlerFactory.test.ts` | 30 passed |

## Cosmiconfig

The original runs with Vitest 0.34.3 and the upstream config, including `mockReset` and `restoreMocks`. Its factories import the real Explorer classes, wrap their constructors, and expose constructor spies. Assertions inspect the resulting options.

The script records these manual steps:

- Mark test-only type imports before the module-mock pass moves imports. Change the top-level dynamic root import to a static import so the root and supporting imports load in one mock generation.
- Migrate the shared helper's `vi.importActual('fs')` to a Node import and keep its Vitest types as type-only imports.
- Resolve the codemod's unknown-spy-origin TODOs in free assertion helpers by reading Node call records through `call.arguments`.
- Clear the two constructor spies before each test, preserving the upstream mock reset behavior.
- Supply `createRequire` for the CommonJS loader and derive the test's `__dirname` from `import.meta.url`.
- Emit upstream source with TypeScript's import elision, retaining the source paths. This accommodates its non-verbatim type imports and exports; it is not a claim that Node's type stripper handles them automatically.

The complete selected suite runs in the processes pool because it calls `process.chdir`, which Node worker threads do not support.

## Autosteer

The original selected utility suite runs with Jest 29.7.0 and ts-jest 29.4.5, matching the upstream lockfile, in a Node-only harness. It retains the upstream `moduleNameMapper`; the application's browser setup files and other tests are outside this proof.

The codemod moves the logger factories to `mockImport`, converts unnamed factory spies and `clearAllMocks`, and writes the supported `@/tests/*` and `@/*` aliases. The actual handler imports its logger through `@/main/services/logger`. Unsupported later mapper rules remain reported TODOs; this suite does not use them. No manual test-body edit is needed. Intended runs all 30 tests in both worker pools.

## Benchmark scope

| Project | Commit | Files timed | Passing tests per runner |
| --- | --- | ---: | ---: |
| Radashi | `3abe94b3660ae28caf9b7bf859a541b2fecea373` | 154 / 158 | 780 |
| Pathe | `614844ba1f7f34f051959f3d1a953c54eaeaf3b2` | 1 / 2 | 343 |
| ts-pattern | `05e20b6698228090ed3d86039db75a81eca2a673` | 52 / 53 | 463 |

Each runner gets the same file selection. Files with codemod TODOs are excluded from every runner. Radashi's remaining four files need manual work, and its converted project still uses the existing package shim for a dynamic Vite alias. Pathe's `utils.spec.ts` needs a multiline inline snapshot format update. Pathe's timed file needs one edit: its table repeats a `join` case, so the benchmark numbers the rows in their titles. Its Vitest Chai equality assertions convert automatically.

ts-pattern's `wildcards` is skipped: its titles inside `.forEach` are made from `typeof value` and repeat. The codemod leaves titles made from a loop's values as written, and Intended rejects duplicate titles, so the file needs the index added by hand.

The benchmark checks passing-test counts on every run before reporting timings. It rejects failed conversions, stale cached revisions, unknown suite names and invalid run counts. Results are medians after one warm-up; the README records a five-run measurement on an Apple M1 with Node 22.22.3. Run locally before drawing performance conclusions.

For a worker-count comparison, `pnpm bench:realworld --suite radashi --runs 5 --intended-workers 2` adds an explicitly configured Intended row alongside the unchanged default. It does not change the comparison runners' settings.

Add `--packed` to also build and pack Intended, install its real tarball outside the workspace, and benchmark a clean consumer copy. Project dependencies stay pinned to the originals. Before timing, a loader audit rejects any import from the workspace runtime and observes the packed JavaScript CLI, workers, index, DSL and assertions (JSON package metadata is allowed). Both source and packed runners must report identical passing-test counts. Packing, installation and the audit are excluded from the timings; temporary files are removed on exit.
