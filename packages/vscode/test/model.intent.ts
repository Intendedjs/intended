import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, feature, expect, type IntentMeta } from 'intended'
import { aProject, cli, CLI } from '../../intended/test/helpers.ts'
import { buildTree, groupId, groupResults, intentIds, ndjsonParser, parseLcov, stepId, toUpdates, type Node, type Update } from '../src/model.ts'

const shape = (n: Node): unknown => ({ kind: n.kind, label: n.label, line: n.loc?.line, ...(n.children.length ? { children: n.children.map(shape) } : {}) })

feature('VS Code extension model', () => {
  intent('files sit in a node per folder, folders first, and a folder runs every intent under it')
    .given('intents in e2e/auth, e2e/cart and at the top, and a file in e2e/cart that fails to load', () => {
      const meta = (file: string, title: string) => ({ id: `${file}::${title}`, title, file, loc: `${file}:1:1`, features: [], tags: [], steps: [] }) as unknown as IntentMeta
      return {
        intents: [meta('e2e/cart/checkout.intent.ts', 'buys a mug'), meta('smoke.intent.ts', 'starts'), meta('e2e/auth/login.intent.ts', 'logs in'), meta('e2e/auth/logout.intent.ts', 'logs out')],
        errors: [{ file: 'e2e/cart/broken.intent.ts', message: 'Cannot find module' }],
      }
    })
    .when('building the tree', ({ intents, errors }) => ({ tree: buildTree(intents, errors) }))
    .then('folders nest like the paths, sorted by name, before the files beside them', ({ tree }) => {
      const outline = (n: Node): unknown => ({ [`${n.kind} ${n.label}`]: n.kind === 'file' ? n.id : n.children.map(outline) })
      expect(tree.map(outline)).toEqual([
        { 'folder e2e': [{ 'folder auth': [{ 'file login.intent.ts': 'e2e/auth/login.intent.ts' }, { 'file logout.intent.ts': 'e2e/auth/logout.intent.ts' }] }, { 'folder cart': [{ 'file broken.intent.ts': 'e2e/cart/broken.intent.ts' }, { 'file checkout.intent.ts': 'e2e/cart/checkout.intent.ts' }] }] },
        { 'file smoke.intent.ts': 'smoke.intent.ts' },
      ])
    })
    .and('a folder points at its directory and keeps a load error on its file', ({ tree }) => {
      const cart = tree[0]!.children[1]!
      expect(cart).toMatchObject({ id: 'e2e/cart', file: 'e2e/cart' })
      expect(cart.children[0]!.error).toBe('Cannot find module')
    })
    .and('running a folder runs the intents in it and below it', ({ tree }) => {
      expect(intentIds([tree[0]!.children[0]!])).toEqual(['e2e/auth/login.intent.ts::logs in', 'e2e/auth/logout.intent.ts::logs out'])
      expect(intentIds([tree[0]!])).toHaveLength(3)
    })

  intent('the tree follows files, features, intents and steps, with source lines')
    .given(aProject('basic'))
    .when('listing it like the extension does', async ({ dir }) => {
      const { stdout } = await cli(dir, ['list', '--json'])
      return { tree: buildTree((JSON.parse(stdout) as { intents: IntentMeta[] }).intents) }
    })
    .then('each level is there, in declaration order, with the line of every step', ({ tree }) => {
      expect(tree[0]!.children.slice(3).map((n) => `${n.kind} ${n.label}`)).toEqual(['intent adding 1 and 2', 'intent adding 2 and 2', 'intent closing an account', 'intent interest accrues monthly'])
      tree[0]!.children.splice(3)
      expect(tree.map(shape)).toEqual([
        {
          kind: 'file',
          label: 'account.intent.ts',
          line: undefined,
          children: [
            {
              kind: 'intent',
              label: 'withdrawing cash',
              line: 15,
              children: [
                { kind: 'step', label: 'given an account with $100', line: 16 },
                { kind: 'step', label: 'when the user withdraws $30', line: 17 },
                { kind: 'step', label: 'then the balance is $70', line: 18 },
                { kind: 'step', label: 'and a receipt is issued', line: 19 },
              ],
            },
            {
              kind: 'intent',
              label: 'depositing cash',
              line: 24,
              children: [
                { kind: 'step', label: 'given an account with $10', line: 25 },
                { kind: 'step', label: 'when the user deposits $5', line: 26 },
                { kind: 'step', label: 'then the balance is $15', line: 27 },
              ],
            },
            {
              kind: 'feature',
              label: 'Statements',
              line: 29,
              children: [{ kind: 'intent', label: 'a statement lists the balance', line: 30, children: [{ kind: 'step', label: 'then a statement lists the balance', line: 30 }] }],
            },
          ],
        },
      ])
    })
    .and('running a step, a feature or a file runs the intents below it', ({ dir }) => {
      const file = buildTree((JSON.parse(execFileSync(process.execPath, [CLI, 'list', '--json'], { cwd: dir, encoding: 'utf8' })) as { intents: IntentMeta[] }).intents)[0]!
      const withdraw = file.children[0]!
      expect(intentIds([withdraw.children[2]!])).toEqual(['account.intent.ts::withdrawing cash'])
      expect(intentIds([file.children[2]!])).toEqual(['account.intent.ts::Statements > a statement lists the balance'])
      expect(intentIds([file])).toHaveLength(7)
    })

  intent('shared tests sit under the file that uses them, and steps() groups nest their steps, each linked to where it is written')
    .given(aProject('reuse'))
    .when('listing it like the extension does', async ({ dir }) => {
      const { stdout } = await cli(dir, ['list', '--json', 'checking.intent.ts', 'savings.intent.ts'])
      return { tree: buildTree((JSON.parse(stdout) as { intents: IntentMeta[] }).intents) }
    })
    .then('each intent file has its own copy of the shared test', ({ tree }) =>
      expect(tree.map((f) => [f.label, f.children.map((i) => i.label)])).toEqual([
        ['checking.intent.ts', ['checking: a deposit adds up', 'a rich customer is not healthy']],
        ['savings.intent.ts', ['savings: a deposit adds up']],
      ]),
    )
    .and('groups hold their steps; every node opens the file it is written in', ({ tree }) => {
      const where = (n: Node): unknown => ({ label: n.label, at: `${n.file}:${n.loc?.line}`, ...(n.children.length ? { children: n.children.map(where) } : {}) })
      expect(where(tree[0]!.children[1]!)).toEqual({
        label: 'a rich customer is not healthy',
        at: 'checking.intent.ts:6',
        children: [
          {
            label: 'given a funded customer',
            at: 'checking.intent.ts:7',
            children: [
              { label: 'given a customer', at: 'shared/setup.ts:7' },
              { label: 'and an account with $10', at: 'shared/setup.ts:8' },
              { label: 'and a deposit of 5', at: 'shared/setup.ts:9' },
            ],
          },
          { label: 'and a fortune', at: 'checking.intent.ts:8' },
          { label: 'then the customer is ada', at: 'checking.intent.ts:9' },
          {
            label: 'and a healthy account',
            at: 'checking.intent.ts:10',
            children: [
              { label: 'then the balance is positive', at: 'shared/setup.ts:13' },
              { label: 'and the balance is under 100', at: 'shared/setup.ts:13' },
            ],
          },
        ],
      })
      expect(where(tree[1]!.children[0]!)).toMatchObject({ label: 'savings: a deposit adds up', at: 'shared/setup.ts:17' })
    })
    .and('a group runs its intent', ({ tree }) => expect(intentIds([tree[0]!.children[1]!.children[0]!])).toEqual(['checking.intent.ts::a rich customer is not healthy']))

  intent('a group gets the worst result of its steps once they have all reported')
    .given(aProject('reuse'))
    .when('running it and translating every event', async ({ dir }) => {
      const { stdout: listed } = await cli(dir, ['list', '--json', 'checking.intent.ts'])
      const groups = groupResults(buildTree((JSON.parse(listed) as { intents: IntentMeta[] }).intents))
      const { stdout } = await cli(dir, ['checking.intent.ts', '--reporter', 'ndjson'])
      const updates: Update[] = []
      ndjsonParser((e) => toUpdates(e).forEach((u) => updates.push(u, ...groups(u))))(stdout)
      return { results: Object.fromEntries(updates.flatMap((u) => (u.type === 'result' && u.id.includes('::group:') ? [[u.id, u.outcome]] : []))) }
    })
    .then('a passing setup passes and a check group with one failing step fails', ({ results }) => {
      const id = 'checking.intent.ts::a rich customer is not healthy'
      expect(results).toMatchObject({ [groupId(id, 0)]: 'passed', [groupId(id, 5)]: 'failed' })
      expect(results[groupId('checking.intent.ts::checking: a deposit adds up', 5)]).toBe('passed')
    })

  intent('a run becomes per-step and per-intent results with diffs, locations and output')
    .given(aProject('basic'))
    .when('running it and translating every event', async ({ dir }) => {
      const { stdout } = await cli(dir, ['--reporter', 'ndjson'])
      const updates: Update[] = []
      // Fed in awkward chunks, as a pipe delivers them.
      const feed = ndjsonParser((e) => updates.push(...toUpdates(e)))
      for (let i = 0; i < stdout.length; i += 7) feed(stdout.slice(i, i + 7))
      return { updates }
    })
    .then('the failing intent and its failing step carry the assertion and where it failed', ({ updates }) => {
      const id = 'account.intent.ts::withdrawing cash'
      const failed = (target: string) => updates.find((u) => u.type === 'result' && u.id === target)
      expect(failed(id)).toMatchObject({ outcome: 'failed', messages: [{ message: 'expected length to be 1, received 0', loc: { file: 'account.intent.ts', line: 21, column: 30 } }] })
      expect(failed(stepId(id, 3))).toMatchObject({ outcome: 'failed', messages: [{ expected: '1', actual: '0' }] })
      expect(failed(stepId(id, 0))).toMatchObject({ outcome: 'passed', messages: [] })
    })
    .and('skips and todos are skipped, not failed', ({ updates }) => {
      const outcomes = Object.fromEntries(updates.flatMap((u) => (u.type === 'result' && !u.id.includes('::step:') ? [[u.id, u.outcome]] : [])))
      expect(Object.values(outcomes).sort()).toEqual(['failed', 'passed', 'passed', 'passed', 'passed', 'skipped', 'skipped'])
    })
    .and('console output belongs to its intent', ({ updates }) =>
      expect(updates.filter((u) => u.type === 'output')).toEqual([{ type: 'output', id: 'account.intent.ts::withdrawing cash', text: 'receipts so far: 0\n' }]),
    )

  intent('only the final attempt of a retried intent is a result')
    .given('a final and an earlier attempt', () => ({
      earlier: toUpdates({ v: 1, type: 'intent:end', id: 'a', title: 'a', file: 'f', loc: 'f:1:1', status: 'failed', durationMs: 1, attempt: 1, final: false, artifacts: [] }),
      final: toUpdates({ v: 1, type: 'intent:end', id: 'a', title: 'a', file: 'f', loc: 'f:1:1', status: 'flaky', durationMs: 2, attempt: 2, final: true, artifacts: [] }),
    }))
    .then('the earlier attempt reports nothing', ({ earlier }) => expect(earlier).toEqual([]))
    .and('a flaky pass is a pass, with a note in the output', ({ final }) =>
      expect(final).toEqual([
        { type: 'output', id: 'a', text: 'flaky: passed on attempt 2\n' },
        { type: 'result', id: 'a', outcome: 'passed', durationMs: 2, messages: [] },
      ]),
    )

  intent('LCOV from --coverage becomes per-line, per-function and per-branch counts')
    .given(aProject('coverage'))
    .when('running with coverage', async ({ dir }) => {
      await cli(dir, ['--coverage'])
      return { files: parseLcov(readFileSync(join(dir, '.intended/coverage/lcov.info'), 'utf8')) }
    })
    .then('the measured file has its uncovered lines, functions and branches', ({ files }) => {
      const math = files.find((f) => f.file.endsWith('math.ts'))!
      expect(math.lines.filter((l) => l.count === 0).map((l) => l.line)).toEqual([12, 13, 18, 19, 20])
      expect(math.functions).toEqual([
        { name: 'add', line: 6, count: 1 },
        { name: 'divide', line: 10, count: 1 },
        { name: 'unused', line: 17, count: 0 },
      ])
      expect(math.branches.some((b) => b.count === 0)).toBe(true)
    })
    .and('a file no intent loads is all zeros', ({ files }) => expect(files.find((f) => f.file.endsWith('other.ts'))!.lines.every((l) => l.count === 0)).toBe(true))
})
