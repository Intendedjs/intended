import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runTests } from '@vscode/test-electron'
import { build, type PluginBuild } from 'esbuild'
import { defineEnvironment, intent, expect, step, type Tools } from 'intended'
import type { RunSummary } from '../src/extension.ts'
import { signLicense } from '../src/license.ts'
import { removeDir } from '../../intended/test/helpers.ts'

const PACKAGE = fileURLToPath(new URL('..', import.meta.url))
const INTENDED = fileURLToPath(new URL('../../intended', import.meta.url))
const e2e = { tags: ['e2e'], timeout: 300_000 }

/**
 * The extension and the in-editor suite, bundled the way VS Code loads them (CommonJS, `vscode` external). The
 * extension gets a license public key made here in place of the real one, and the suite keys signed with it.
 */
const bundles = defineEnvironment('bundles', {
  scope: 'worker',
  async setup() {
    const out = mkdtempSync(join(tmpdir(), 'intended-vscode-build-'))
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const secret = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    writeFileSync(join(out, 'license-key.ts'), `export const LICENSE_PUBLIC_KEY = ${JSON.stringify(publicKey.export({ type: 'spki', format: 'pem' }))}\n`)
    const licenses = { valid: signLicense({ name: 'Test Team', seats: 3 }, secret), expired: signLicense({ name: 'Old Team', expires: '2020-01-31' }, secret) }
    const testKey = { name: 'test license key', setup: (b: PluginBuild) => b.onResolve({ filter: /[/\\]license-key\.ts$/ }, () => ({ path: join(out, 'license-key.ts') })) }
    const common = { bundle: true, platform: 'node' as const, format: 'cjs' as const, target: 'node20', external: ['vscode'], logLevel: 'error' as const }
    // dist/ gets the test key too; `vsce package` rebuilds it with the real one (vscode:prepublish).
    await build({ ...common, entryPoints: [join(PACKAGE, 'src/extension.ts')], outfile: join(PACKAGE, 'dist/extension.cjs'), plugins: [testKey] })
    await build({ ...common, entryPoints: [join(PACKAGE, 'test/suite.ts')], outfile: join(out, 'suite.cjs') })
    await build({ ...common, entryPoints: [join(PACKAGE, 'test/suite-node.ts')], outfile: join(out, 'suite-node.cjs') })
    await build({ ...common, entryPoints: [join(PACKAGE, 'test/example-suite.ts')], outfile: join(out, 'example-suite.cjs') })
    return { suite: join(out, 'suite.cjs'), nodeSuite: join(out, 'suite-node.cjs'), out, licenses }
  },
  teardown: ({ out }) => removeDir(out),
})

const aWorkspace = step('a workspace with intents, a source file and a file that fails to load', (_: unknown, t: Tools) => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'intended-vscode-ws-')))
  cpSync(join(PACKAGE, 'test/fixtures/workspace'), workspace, { recursive: true })
  mkdirSync(join(workspace, 'node_modules'))
  symlinkSync(INTENDED, join(workspace, 'node_modules/intended'), process.platform === 'win32' ? 'junction' : 'dir')
  t.cleanup(() => removeDir(workspace))
  return { workspace }
})

type Seen = { id: string; label: string; line?: number; error?: string; children?: Seen[] }
type Observed = { error?: string; activatedByWorkspace: boolean; tree: Seen[]; run: RunSummary; coverage: RunSummary; debug: RunSummary; stops: Array<{ file: string; line: number }>; rediscovered?: Seen; folderRun: RunSummary; continuousSupported: boolean; continuousFirst: RunSummary; continuousRerun: RunSummary; continuousStopped: boolean; explorer: { features: Shown[]; steps: Shown[]; latestFailure: string }; explorerRun: RunSummary; inspected: string; backToFailure: string; pro: { before: unknown; expired: unknown; entered: unknown; allowed: boolean; removed: unknown } }
type Shown = { label: string; description?: string; icon: string; children?: Shown[] }

const CART = 'cart.intent.ts::Cart > '
const CHECKOUT = 'checkout.intent.ts::'
const outcomes = (s: RunSummary) => Object.fromEntries(Object.entries(s.results).map(([id, o]) => [id.replace(CART, ''), o]))

intent
  .each([{ version: '1.96.0' }, { version: 'stable' }])('the extension runs, debugs, measures and continuously reruns intents in VS Code $version', e2e)
    .given(bundles)
    .and(aWorkspace)
    .when('VS Code opens it and the suite drives the Testing view', async ({ bundles, workspace, version }, t) => {
      const results = join(bundles.out, `observed-${version}.json`)
      const profile = mkdtempSync(join(tmpdir(), 'intended-vscode-profile-'))
      t.cleanup(() => removeDir(profile))
      await runTests({
        version,
        cachePath: join(PACKAGE, '.vscode-test'),
        extensionDevelopmentPath: PACKAGE,
        extensionTestsPath: bundles.suite,
        extensionTestsEnv: { INTENDED_VSCODE_OUT: results, INTENDED_TEST_LICENSE: bundles.licenses.valid, INTENDED_TEST_LICENSE_EXPIRED: bundles.licenses.expired },
        launchArgs: [workspace, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--user-data-dir', profile],
      })
      return { seen: JSON.parse(readFileSync(results, 'utf8')) as Observed }
    })
    .then('the suite finished without an error', ({ seen }) => expect(seen.error).toBeUndefined())
    .and('the extension activated because the workspace has intents', ({ seen }) => expect(seen.activatedByWorkspace).toBe(true))
    .and('the tree has folders, files, features, intents, reusable groups and steps on their source lines, opening shared code where it is written', ({ seen }) =>
      expect(seen.tree).toEqual([
        {
          id: 'auth',
          label: 'auth',
          children: [
            {
              id: 'auth/login.intent.ts',
              label: 'login.intent.ts',
              file: 'auth/login.intent.ts',
              children: [{ id: 'auth/login.intent.ts::a user logs in', label: 'a user logs in', line: 3, children: [{ id: 'auth/login.intent.ts::a user logs in::step:0', label: 'then a user logs in', line: 3 }] }],
            },
          ],
        },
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
        {
          id: 'checkout.intent.ts',
          label: 'checkout.intent.ts',
          children: [
            {
              id: `${CHECKOUT}an empty cart totals 0`,
              label: 'an empty cart totals 0',
              file: 'shared/checkout.ts',
              line: 16,
              children: [{ id: `${CHECKOUT}an empty cart totals 0::step:0`, label: 'then an empty cart totals 0', line: 16 }],
            },
            {
              id: `${CHECKOUT}checking out`,
              label: 'checking out',
              line: 4,
              children: [
                {
                  id: `${CHECKOUT}checking out::group:0`,
                  label: 'given a cart of two',
                  line: 4,
                  children: [
                    { id: `${CHECKOUT}checking out::step:0`, label: 'given a mug', file: 'shared/checkout.ts', line: 6 },
                    { id: `${CHECKOUT}checking out::step:1`, label: 'and a pen', file: 'shared/checkout.ts', line: 7 },
                  ],
                },
                {
                  id: `${CHECKOUT}checking out::group:2`,
                  label: 'then a valid total',
                  line: 4,
                  children: [
                    { id: `${CHECKOUT}checking out::step:2`, label: 'then it is positive', file: 'shared/checkout.ts', line: 12 },
                    { id: `${CHECKOUT}checking out::step:3`, label: 'and it is 6', file: 'shared/checkout.ts', line: 13 },
                  ],
                },
              ],
            },
          ],
        },
      ]),
    )
    .and('Run All reports every intent, reusable group and step', ({ seen }) =>
      expect(outcomes(seen.run)).toEqual({
        'totals add up::step:0': 'passed',
        'totals add up::step:1': 'passed',
        'totals add up::step:2': 'passed',
        'totals add up': 'passed',
        'a discount applies::step:0': 'passed',
        'a discount applies::step:1': 'failed',
        'a discount applies': 'failed',
        'gift cards': 'skipped',
        [`${CHECKOUT}checking out::step:0`]: 'passed',
        [`${CHECKOUT}checking out::step:1`]: 'passed',
        [`${CHECKOUT}checking out::group:0`]: 'passed',
        [`${CHECKOUT}checking out::step:2`]: 'passed',
        [`${CHECKOUT}checking out::step:3`]: 'failed',
        [`${CHECKOUT}checking out::group:2`]: 'failed',
        [`${CHECKOUT}checking out`]: 'failed',
        [`${CHECKOUT}an empty cart totals 0::step:0`]: 'passed',
        [`${CHECKOUT}an empty cart totals 0`]: 'passed',
        'auth/login.intent.ts::a user logs in::step:0': 'passed',
        'auth/login.intent.ts::a user logs in': 'passed',
      }),
    )
    .and('the failure carries the expected and actual values at the failing line', ({ seen }) =>
      expect(seen.run.messages[`${CART}a discount applies::step:1`]).toMatchObject([{ message: 'expected 10 to be 9', expected: '9', actual: '10', loc: { file: 'cart.intent.ts', line: 14 } }]),
    )
    .and('a failing check in a shared group points at its line in the shared file', ({ seen }) =>
      expect(seen.run.messages[`${CHECKOUT}checking out::step:3`]).toMatchObject([{ message: 'expected 5 to be 6', expected: '6', actual: '5', loc: { file: 'shared/checkout.ts', line: 13 } }]),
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
    .and('the Run profile offers continuous run', ({ seen }) => expect(seen.continuousSupported).toBe(true))
    .and('continuous run starts with a full run', ({ seen }) =>
      expect(seen.continuousFirst).toMatchObject({ continuous: true, results: { [`${CART}a discount applies`]: 'failed', 'added.intent.ts::added later': 'passed' } }),
    )
    .and('saving a fix reruns only the affected file, and the result turns green', ({ seen }) => {
      expect(seen.continuousRerun).toMatchObject({ continuous: true, results: { [`${CART}a discount applies`]: 'passed' } })
      expect(Object.keys(seen.continuousRerun.results).every((id) => id.startsWith('cart.intent.ts::'))).toBe(true)
    })
    .and('turning continuous run off stops the watcher', ({ seen }) => expect(seen.continuousStopped).toBe(true))
    .and('running a folder runs only the intents in it', ({ seen }) =>
      expect(seen.folderRun.results).toEqual({ 'auth/login.intent.ts::a user logs in::step:0': 'passed', 'auth/login.intent.ts::a user logs in': 'passed' }),
    )
    .and('the Intended explorer shows intents by feature across files, with each result', ({ seen }) =>
      expect(seen.explorer.features).toEqual([
        {
          label: 'Cart',
          icon: 'error',
          children: [
            { label: 'totals add up', icon: 'pass', children: [{ label: 'given two items', icon: 'pass' }, { label: 'when totalling them', icon: 'pass' }, { label: 'then the sum is 5', icon: 'pass' }] },
            { label: 'a discount applies', icon: 'error', children: [{ label: 'given a cart of 10', icon: 'pass' }, { label: 'then the total is 9', icon: 'error' }] },
            { label: 'gift cards', icon: 'circle-slash', children: [{ label: 'then gift cards', icon: 'circle-slash' }] },
          ],
        },
        {
          label: 'No feature',
          icon: 'error',
          children: [
            { label: 'a user logs in', icon: 'pass', children: [{ label: 'then a user logs in', icon: 'pass' }] },
            {
              label: 'checking out',
              icon: 'error',
              children: [
                { label: 'given a cart of two', icon: 'pass', children: [{ label: 'given a mug', icon: 'pass' }, { label: 'and a pen', icon: 'pass' }] },
                { label: 'then a valid total', icon: 'error', children: [{ label: 'then it is positive', icon: 'pass' }, { label: 'and it is 6', icon: 'error' }] },
              ],
            },
            { label: 'an empty cart totals 0', icon: 'pass', children: [{ label: 'then an empty cart totals 0', icon: 'pass' }] },
          ],
        },
      ]),
    )
    .and('its steps library lists each shared group where it is defined, with how each use went', ({ seen }) =>
      expect(seen.explorer.steps).toEqual([
        { label: 'a cart of two', description: 'checkout.ts:4 · 1 use', icon: 'pass', children: [{ label: 'checking out', icon: 'pass', children: [{ label: 'given a mug', icon: 'pass' }, { label: 'and a pen', icon: 'pass' }] }] },
        { label: 'a valid total', description: 'checkout.ts:10 · 1 use', icon: 'error', children: [{ label: 'checking out', icon: 'error', children: [{ label: 'then it is positive', icon: 'pass' }, { label: 'and it is 6', icon: 'error' }] }] },
      ]),
    )
    .and('after a run, the Inspector shows the latest failure with its diff', ({ seen }) => {
      // Run All fails two intents in different files on parallel workers, so either can finish last.
      expect(seen.explorer.latestFailure).toMatch(/(a discount applies|checking out)<\/h2>/)
      expect(seen.explorer.latestFailure).toContain('<h4>Expected</h4>')
    })
    .and('running a feature from the explorer runs its intents', ({ seen }) =>
      expect(Object.keys(seen.explorerRun.results).filter((id) => !id.includes('::step:')).sort()).toEqual([`${CART}a discount applies`, `${CART}gift cards`, `${CART}totals add up`]),
    )
    .and('selecting an intent shows it, and Show Latest Failure goes back', ({ seen }) => {
      expect(seen.inspected).toContain('totals add up</h2>')
      expect(seen.inspected).not.toContain('Failure')
      // After running only the Cart feature, its one failure is the latest.
      expect(seen.backToFailure).toContain('a discount applies</h2>')
      expect(seen.backToFailure).toContain('<h4>Expected</h4><pre class="expected">9</pre></div><div><h4>Received</h4><pre class="actual">10</pre>')
    })
    .and('Intended Pro starts off, refuses an expired key, and a valid key unlocks Pro features until it is removed', ({ seen }) =>
      expect(seen.pro).toEqual({ before: null, expired: null, entered: { name: 'Test Team', seats: 3, plan: 'pro' }, allowed: true, removed: null }),
    )
    .and('a new intent file appears without a refresh', ({ seen }) =>
      expect(seen.rediscovered).toEqual({ id: 'added.intent.ts', label: 'added.intent.ts', children: [{ id: 'added.intent.ts::added later', label: 'added later', line: 2, children: [{ id: 'added.intent.ts::added later::step:0', label: 'then added later', line: 2 }] }] }),
    )

// Opened from the Dock, VS Code may fail to read the login shell's PATH (it gives up after 10s and keeps that for the
// session); Node from nvm or Homebrew is then not on the PATH the extension gets.
intent('without Node on its PATH, the extension finds it through the login shell', e2e)
  .given(bundles)
  .and(aWorkspace)
  .and('a login shell that prints startup noise and knows where Node is', ({ bundles }) => {
    const shell = join(bundles.out, 'login-shell.sh')
    writeFileSync(shell, `#!/bin/sh\necho 'welcome to this shell'\necho '/not/a/node'\necho '${process.execPath}'\n`)
    chmodSync(shell, 0o755)
    return { shell }
  })
  .when('VS Code starts without the shell environment and a PATH that has no Node', async ({ bundles, workspace, shell }, t) => {
    const results = join(bundles.out, 'observed-node.json')
    const profile = mkdtempSync(join(tmpdir(), 'intended-vscode-profile-'))
    t.cleanup(() => removeDir(profile))
    await runTests({
      version: 'stable',
      cachePath: join(PACKAGE, '.vscode-test'),
      extensionDevelopmentPath: PACKAGE,
      extensionTestsPath: bundles.nodeSuite,
      extensionTestsEnv: { INTENDED_VSCODE_OUT: results, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', SHELL: shell },
      launchArgs: [workspace, '--force-disable-user-env', '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--user-data-dir', profile],
    })
    return { seen: JSON.parse(readFileSync(results, 'utf8')) as { error?: string; files: string[]; trace: string[]; run?: RunSummary } }
  })
  .then('the extension uses the Node the shell named', ({ seen }) => expect(seen.trace).toContain(`Node.js: ${process.execPath}`))
  .and('discovery found the folder and the intent files', ({ seen }) => expect(seen.files).toEqual(['auth', 'broken.intent.ts', 'cart.intent.ts', 'checkout.intent.ts']))
  .and('a run reports results', ({ seen }) => expect(seen.run?.results).toMatchObject({ [`${CART}a discount applies`]: 'failed', [`${CART}totals add up`]: 'passed' }))

/** The load error names the missing module; its exact wording is Node's. */
function expect_loadError(seen: Observed): string {
  const error = seen.tree.find((n) => n.id === 'broken.intent.ts')?.error ?? ''
  expect(error).toContain('missing.ts')
  return error
}

/** LCOV paths are absolute. */
function expect_cartPath(seen: Observed): string {
  const file = seen.coverage.coverage.find((c) => c.file.endsWith('cart.ts'))?.file ?? ''
  expect(file.endsWith('/src/cart.ts') || file.endsWith('\\src\\cart.ts')).toBe(true)
  return file
}

intent('the VS Code example shows its results and timings in the extension', e2e)
  .given(bundles)
  .when('running the checked-in example inside VS Code', async ({ bundles }, t) => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'intended-vscode-example-')))
    t.cleanup(() => removeDir(workspace))
    cpSync(fileURLToPath(new URL('../../../examples/vscode-demo', import.meta.url)), workspace, {
      recursive: true, filter: file => !/[/\\](node_modules|\.intended)$/.test(file),
    })
    mkdirSync(join(workspace, 'node_modules'), { recursive: true })
    symlinkSync(INTENDED, join(workspace, 'node_modules/intended'), process.platform === 'win32' ? 'junction' : 'dir')
    // The uploader reads the real local branch; keep default-branch dashboard stats representative.
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: workspace })
    const results = join(bundles.out, 'example-observed.json')
    const profile = mkdtempSync(join(tmpdir(), 'ivsc-'))
    t.cleanup(() => removeDir(profile))
    await runTests({
      version: 'stable', cachePath: join(PACKAGE, '.vscode-test'),
      extensionDevelopmentPath: [PACKAGE, join(workspace, 'cloud-bridge')], extensionTestsPath: join(bundles.out, 'example-suite.cjs'),
      extensionTestsEnv: { INTENDED_VSCODE_OUT: results, ...(process.env.INTENDED_CLOUD_ENV ? { INTENDED_CLOUD_ENV: process.env.INTENDED_CLOUD_ENV, INTENDED_CLOUD_UPLOADER: process.env.INTENDED_CLOUD_UPLOADER ?? '' } : {}) },
      launchArgs: [workspace, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--user-data-dir', profile],
    })
    return JSON.parse(readFileSync(results, 'utf8')) as { count: number; inspector: string; summary: RunSummary; upload?: { ok: boolean; total: number; passed: number; failed: number } }
  })
  .then('all four example intents pass', ({ count, summary }) => {
    expect(count).toBe(4)
    expect(summary.error).toBeUndefined()
    expect(Object.entries(summary.results).filter(([id]) => !id.includes('::step:')).map(([, status]) => status)).toEqual(['passed', 'passed', 'passed', 'passed'])
  })
  .and('the Inspector displays the result, context and timings', ({ inspector }) => {
    expect(inspector).toContain('passed')
    expect(inspector).toContain('1550')
    expect(inspector).toContain('class="time"')
  })
  .and('configured Cloud uploads contain the same four results', ({ upload }) => {
    if (process.env.INTENDED_CLOUD_ENV) expect(upload).toMatchObject({ ok: true, total: 4, passed: 4, failed: 0 })
  })
