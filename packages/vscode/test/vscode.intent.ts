import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runTests } from '@vscode/test-electron'
import { build } from 'esbuild'
import { defineEnvironment, intent, expect } from 'intended'
import type { RunSummary } from '../src/extension.ts'
import { removeDir } from '../../intended/test/helpers.ts'

const PACKAGE = fileURLToPath(new URL('..', import.meta.url))
const INTENDED = fileURLToPath(new URL('../../intended', import.meta.url))
const e2e = { tags: ['e2e'], timeout: 300_000 }

/** The extension and the in-editor suite, bundled the way VS Code loads them (CommonJS, `vscode` external). */
const bundles = defineEnvironment('bundles', {
  scope: 'worker',
  async setup() {
    const out = mkdtempSync(join(tmpdir(), 'intended-vscode-build-'))
    const common = { bundle: true, platform: 'node' as const, format: 'cjs' as const, target: 'node20', external: ['vscode'], logLevel: 'error' as const }
    await build({ ...common, entryPoints: [join(PACKAGE, 'src/extension.ts')], outfile: join(PACKAGE, 'dist/extension.cjs') })
    await build({ ...common, entryPoints: [join(PACKAGE, 'test/suite.ts')], outfile: join(out, 'suite.cjs') })
    return { suite: join(out, 'suite.cjs'), out }
  },
  teardown: ({ out }) => removeDir(out),
})

type Seen = { id: string; label: string; line?: number; error?: string; children?: Seen[] }
type Observed = { error?: string; activatedByWorkspace: boolean; tree: Seen[]; run: RunSummary; coverage: RunSummary; debug: RunSummary; stops: Array<{ file: string; line: number }>; rediscovered?: Seen }

const CART = 'cart.intent.ts::Cart > '
const outcomes = (s: RunSummary) => Object.fromEntries(Object.entries(s.results).map(([id, o]) => [id.replace(CART, ''), o]))

intent.each([{ version: '1.96.0' }, { version: 'stable' }])('the extension runs, debugs and measures intents in VS Code $version', (it, row) =>
  it
    .given(bundles)
    .and('a workspace with intents, a source file and a file that fails to load', (_, t) => {
      const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'intended-vscode-ws-')))
      cpSync(join(PACKAGE, 'test/fixtures/workspace'), workspace, { recursive: true })
      mkdirSync(join(workspace, 'node_modules'))
      symlinkSync(INTENDED, join(workspace, 'node_modules/intended'), process.platform === 'win32' ? 'junction' : 'dir')
      t.cleanup(() => removeDir(workspace))
      return { workspace }
    })
    .when('VS Code opens it and the suite drives the Testing view', async ({ bundles, workspace }, t) => {
      const results = join(bundles.out, `observed-${row.version}.json`)
      const profile = mkdtempSync(join(tmpdir(), 'intended-vscode-profile-'))
      t.cleanup(() => removeDir(profile))
      await runTests({
        version: row.version,
        cachePath: join(PACKAGE, '.vscode-test'),
        extensionDevelopmentPath: PACKAGE,
        extensionTestsPath: bundles.suite,
        extensionTestsEnv: { INTENDED_VSCODE_OUT: results },
        launchArgs: [workspace, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--user-data-dir', profile],
      })
      return { seen: JSON.parse(readFileSync(results, 'utf8')) as Observed }
    })
    .then('the suite finished without an error', ({ seen }) => expect(seen.error).toBeUndefined())
    .and('the extension activated because the workspace has intents', ({ seen }) => expect(seen.activatedByWorkspace).toBe(true))
    .and('the tree has files, features, intents and steps on their source lines', ({ seen }) =>
      expect(seen.tree).toEqual([
        { id: 'broken.intent.ts', label: 'broken.intent.ts', error: expect_loadError(seen) },
        {
          id: 'cart.intent.ts',
          label: 'cart.intent.ts',
          children: [
            {
              id: 'cart.intent.ts::Cart',
              label: 'Cart',
              line: 4,
              children: [
                {
                  id: `${CART}a discount applies`,
                  label: 'a discount applies',
                  line: 10,
                  children: [
                    { id: `${CART}a discount applies::step:0`, label: 'given a cart of 10', line: 11 },
                    { id: `${CART}a discount applies::step:1`, label: 'then the total is 9', line: 12 },
                  ],
                },
                { id: `${CART}gift cards`, label: 'gift cards', line: 17, children: [{ id: `${CART}gift cards::step:0`, label: 'then gift cards', line: 17 }] },
                {
                  id: `${CART}totals add up`,
                  label: 'totals add up',
                  line: 5,
                  children: [
                    { id: `${CART}totals add up::step:0`, label: 'given two items', line: 6 },
                    { id: `${CART}totals add up::step:1`, label: 'when totalling them', line: 7 },
                    { id: `${CART}totals add up::step:2`, label: 'then the sum is 5', line: 8 },
                  ],
                },
              ],
            },
          ],
        },
      ]),
    )
    .and('Run All reports every intent and step', ({ seen }) =>
      expect(outcomes(seen.run)).toEqual({
        'totals add up::step:0': 'passed',
        'totals add up::step:1': 'passed',
        'totals add up::step:2': 'passed',
        'totals add up': 'passed',
        'a discount applies::step:0': 'passed',
        'a discount applies::step:1': 'failed',
        'a discount applies': 'failed',
        'gift cards': 'skipped',
      }),
    )
    .and('the failure carries the expected and actual values at the failing line', ({ seen }) =>
      expect(seen.run.messages[`${CART}a discount applies::step:1`]).toMatchObject([{ message: 'expected 10 to be 9', expected: '9', actual: '10', loc: { file: 'cart.intent.ts', line: 14 } }]),
    )
    .and('console output and the load error reach the output', ({ seen }) => {
      expect(seen.run.output).toContain('checking the discount')
      expect(seen.run.output).toContain('failed to load broken.intent.ts')
    })
    .and('Run with Coverage measures the source file', ({ seen }) =>
      expect(seen.coverage.coverage.find((c) => c.file.endsWith('cart.ts'))).toEqual({ file: expect_cartPath(seen), covered: 4, total: 6 }),
    )
    .and('Debug All gives the same results and stops at a breakpoint in a step', ({ seen }) => {
      expect(outcomes(seen.debug)).toEqual(outcomes(seen.run))
      expect(seen.stops).toEqual([{ file: 'cart.intent.ts', line: 8 }])
    })
    .and('a new intent file appears without a refresh', ({ seen }) =>
      expect(seen.rediscovered).toEqual({ id: 'added.intent.ts', label: 'added.intent.ts', children: [{ id: 'added.intent.ts::added later', label: 'added later', line: 2, children: [{ id: 'added.intent.ts::added later::step:0', label: 'then added later', line: 2 }] }] }),
    ),
  e2e,
)

/** The load error names the missing module; its exact wording is Node's. */
function expect_loadError(seen: Observed): string {
  const error = seen.tree[0]?.error ?? ''
  expect(error).toContain('missing.ts')
  return error
}

/** LCOV paths are absolute. */
function expect_cartPath(seen: Observed): string {
  const file = seen.coverage.coverage.find((c) => c.file.endsWith('cart.ts'))?.file ?? ''
  expect(file.endsWith('/src/cart.ts') || file.endsWith('\\src\\cart.ts')).toBe(true)
  return file
}
