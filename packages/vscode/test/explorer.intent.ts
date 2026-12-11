import { intent, feature, expect, type IntentMeta, type RunEvent } from 'intended'
import { aProject, cli } from '../../intended/test/helpers.ts'
import { featureTree, intentIds, Results, stepsLibrary, withTag, type Node } from '../src/model.ts'
import { inspectorBody, inspectorHtml } from '../src/inspector.ts'

const outline = (n: Node): unknown => (n.kind === 'intent' ? n.label : { [`${n.kind} ${n.label}`]: n.children.map(outline) })

const meta = (file: string, title: string, features: string[] = [], tags: string[] = []): IntentMeta => ({
  id: `${file}::${[...features, title].join(' > ')}`,
  title,
  file,
  loc: `${file}:3:1`,
  features,
  featureLocs: features.map((_, i) => `${file}:${i + 1}:1`),
  tags,
  mode: 'run',
  concurrent: false,
  steps: [
    { kind: 'given', keyword: 'given', title: 'a cart', loc: `${file}:4:4` },
    { kind: 'then', keyword: 'then', title: 'the total is 9', loc: `${file}:5:4` },
  ],
})

const ev = (e: Record<string, unknown>) => ({ v: 1, attempt: 1, ...e }) as RunEvent
const end = (id: string, status: string, extra: Record<string, unknown> = {}) => ev({ type: 'intent:end', id, title: 't', file: 'f', loc: 'f:1:1', status, durationMs: 12, final: true, artifacts: [], ...extra })

feature('VS Code explorer', () => {
  intent('features gather their intents across files, nested as declared, with loose intents last')
    .given('intents in two files under Cart and Cart > Discounts, one tagged, and one outside any feature', () => ({
      intents: [
        meta('cart.intent.ts', 'totals add up', ['Cart']),
        meta('discounts.intent.ts', 'pro users get 10% off', ['Cart', 'Discounts'], ['e2e']),
        meta('smoke.intent.ts', 'the app starts'),
        meta('checkout.intent.ts', 'an empty cart totals 0', ['Cart']),
      ],
    }))
    .when('building the feature tree', ({ intents }) => ({ tree: featureTree(intents) }))
    .then('a feature from two files is one node, and loose intents sit under "No feature"', ({ tree }) =>
      expect(tree.map(outline)).toEqual([{ 'feature Cart': ['totals add up', { 'feature Discounts': ['pro users get 10% off'] }, 'an empty cart totals 0'] }, { 'feature No feature': ['the app starts'] }]),
    )
    .and('a feature opens where it was first declared, and runs every intent under it', ({ tree }) => {
      expect(tree[0]).toMatchObject({ file: 'cart.intent.ts', loc: { line: 1 } })
      expect(intentIds([tree[0]!])).toEqual(['cart.intent.ts::Cart > totals add up', 'discounts.intent.ts::Cart > Discounts > pro users get 10% off', 'checkout.intent.ts::Cart > an empty cart totals 0'])
    })
    .and('intents keep their steps', ({ tree }) => expect(tree[0]!.children[0]!.children.map((s) => s.label)).toEqual(['given a cart', 'then the total is 9']))
    .and('filtering by a tag keeps only its intents and the features above them', ({ tree }) =>
      expect(withTag(tree, 'e2e').map(outline)).toEqual([{ 'feature Cart': [{ 'feature Discounts': ['pro users get 10% off'] }] }]),
    )

  intent('the steps library lists each steps() group where it is defined, with every intent that uses it')
    .given(aProject('reuse'))
    .when('listing it like the extension does', async ({ dir }) => {
      const { stdout } = await cli(dir, ['list', '--json', 'checking.intent.ts', 'savings.intent.ts'])
      return { library: stepsLibrary((JSON.parse(stdout) as { intents: IntentMeta[] }).intents) }
    })
    .then('one node per group, in file order, with where it is and how often it is used', ({ library }) =>
      expect(library.map((g) => [g.label, g.description, g.file, g.loc?.line])).toEqual([
        ['a funded customer', 'setup.ts:5 · 3 uses', 'shared/setup.ts', 5],
        ['a healthy account', 'setup.ts:12 · 3 uses', 'shared/setup.ts', 12],
      ]),
    )
    .and('each use is the intent, opening where the group is added', ({ library }) =>
      expect(library[0]!.children.map((u) => [u.label, `${u.file}:${u.loc?.line}`, u.intentId])).toEqual([
        ['checking: a deposit adds up', 'shared/setup.ts:18', 'checking.intent.ts::checking: a deposit adds up'],
        ['a rich customer is not healthy', 'checking.intent.ts:7', 'checking.intent.ts::a rich customer is not healthy'],
        ['savings: a deposit adds up', 'shared/setup.ts:18', 'savings.intent.ts::savings: a deposit adds up'],
      ]),
    )
    .and('a use holds the steps of the group as they ran in that intent', ({ library }) =>
      expect(library[0]!.children[1]!.children.map((s) => [s.label, s.id])).toEqual([
        ['given a customer', 'checking.intent.ts::a rich customer is not healthy::step:0'],
        ['and an account with $10', 'checking.intent.ts::a rich customer is not healthy::step:1'],
        ['and a deposit of 5', 'checking.intent.ts::a rich customer is not healthy::step:2'],
      ]),
    )
    .and('running a group runs every intent that uses it', ({ library }) => expect(intentIds([library[1]!])).toHaveLength(3))

  intent('a parameterized group is one entry; a use shows its own title when it differs')
    .given('two intents adding one group with different arguments', () => {
      const use = (title: string, plan: string): IntentMeta => ({
        ...meta('shop.intent.ts', title),
        steps: [{ kind: 'given', keyword: 'given', title: 'a user', loc: 'support.ts:9:20', group: { title: `a ${plan} shopper`, loc: 'shop.intent.ts:4:6', defined: 'support.ts:9:3' } }],
      })
      return { intents: [use('buys at full price', 'free'), use('gets 10% off', 'pro')] }
    })
    .when('building the library', ({ intents }) => ({ library: stepsLibrary(intents) }))
    .then('one group, named as first used', ({ library }) => expect(library.map((g) => [g.label, g.description])).toEqual([['a free shopper', 'support.ts:9 · 2 uses']]))
    .and('the other use names its variant', ({ library }) => expect(library[0]!.children.map((u) => [u.label, u.description])).toEqual([['buys at full price', undefined], ['gets 10% off', 'a pro shopper']]))

  intent('results keep the final attempt of each intent and its steps, and remember the latest failure until it passes')
    .given('a feature tree and a results store', () => {
      const intents = [meta('cart.intent.ts', 'a discount applies', ['Cart']), meta('cart.intent.ts', 'totals add up', ['Cart'])]
      return { tree: featureTree(intents), results: new Results(), ids: intents.map((i) => i.id) }
    })
    .when('one intent fails on its second step after a failed first attempt, and the other passes', ({ results, ids: [bad, good] }) => {
      const changed = [
        ev({ type: 'intent:start', id: bad }),
        ev({ type: 'step:end', id: bad, index: 0, status: 'failed', durationMs: 1 }),
        end(bad!, 'failed', { final: false }),
        ev({ type: 'intent:start', id: bad, attempt: 2 }),
        ev({ type: 'step:end', id: bad, index: 0, status: 'passed', durationMs: 2 }),
        ev({ type: 'step:end', id: bad, index: 1, status: 'failed', durationMs: 3, error: { message: 'expected 10 to be 9' } }),
        end(bad!, 'failed', { attempt: 2, context: { items: [10] }, metrics: { ms: 12.5 } }),
        ev({ type: 'intent:start', id: good }),
        end(good!, 'passed'),
      ].map((e) => results.add(e))
      return { changed }
    })
    .then('only final results count as changes', ({ changed }) => expect(changed).toEqual([false, false, false, false, false, false, true, false, true]))
    .and('the final attempt is kept, step by step', ({ results, ids: [bad] }) =>
      expect(results.intents.get(bad!)).toMatchObject({ status: 'failed', attempt: 2, context: { items: [10] }, metrics: { ms: 12.5 }, steps: [{ index: 0, status: 'passed' }, { index: 1, status: 'failed' }] }),
    )
    .and('nodes get statuses: a step its own, a feature the worst of its intents', ({ results, tree }) => {
      const cart = tree[0]!
      expect(cart.children[0]!.children.map((s) => results.status(s))).toEqual(['passed', 'failed'])
      expect([results.status(cart.children[1]!), results.status(cart)]).toEqual(['passed', 'failed'])
    })
    .and('the steps of a skipped intent read as skipped', ({ results, tree, ids: [, good] }) => {
      results.add(end(good!, 'skipped'))
      expect(tree[0]!.children[1]!.children.map((s) => results.status(s))).toEqual(['skipped', 'skipped'])
      results.add(end(good!, 'passed'))
    })
    .and('the latest failure is remembered until that intent passes', ({ results, ids: [bad] }) => {
      expect(results.lastFailure).toBe(bad)
      results.add(end(bad!, 'passed'))
      expect(results.lastFailure).toBeUndefined()
    })

  intent('the inspector shows the steps, the failure with its diff, the context, metrics, kept files and the rerun command, escaped')
    .given('a failed intent with a diff, context, a screenshot and markup in its title', () => {
      const intent = { ...meta('cart.intent.ts', 'a <b>discount</b> applies', ['Cart']), loc: 'cart.intent.ts:10:3' }
      const error = { message: 'expected 10 to be 9', expected: '9', actual: '10', loc: 'cart.intent.ts:14:7' }
      return {
        intent,
        result: {
          status: 'failed' as const,
          durationMs: 1500,
          attempt: 1,
          error,
          context: { items: [10] },
          metrics: { 'p95 <ms>': 812.4, items: 3 },
          artifacts: [{ name: 'screenshot', path: '.intended/artifacts/x/screenshot.png' }],
          rerun: "intended run --id 'cart.intent.ts::Cart > a <b>discount</b> applies'",
          steps: [
            { index: 0, status: 'passed' as const, durationMs: 4 },
            { index: 1, status: 'failed' as const, durationMs: 9, error },
          ],
        },
      }
    })
    .when('rendering it', ({ intent, result }) => ({ html: inspectorBody(intent, result) }))
    .then('the title is escaped and the status, time and source link show', ({ html }) => {
      expect(html).toContain('a &#60;b&#62;discount&#60;/b&#62; applies')
      expect(html).not.toContain('<b>')
      expect(html).toContain('<span class="failed">failed</span> · 1.5 s · <a href="#" data-open=')
    })
    .and('each step has its mark and time, linked to its source', ({ html }) => {
      expect(html).toMatch(/<li class="passed"><span class="mark" aria-hidden="true">✓<\/span><span class="kw">given<\/span> <a href="#" data-open="[^"]+">a cart<\/a><span class="time">4 ms<\/span><\/li>/)
      expect(html).toContain('<li class="failed"><span class="mark" aria-hidden="true">✗</span>')
    })
    .and('the failure shows its message and expected against received', ({ html }) => {
      expect(html).toContain('<pre class="message">expected 10 to be 9</pre>')
      expect(html).toContain('<h4>Expected</h4><pre class="expected">9</pre></div><div><h4>Received</h4><pre class="actual">10</pre>')
    })
    .and('the context, metrics, kept files and the rerun command follow', ({ html }) => {
      expect(html).toContain('<pre class="context">{\n  &#34;items&#34;: [\n    10\n  ]\n}</pre>')
      expect(html).toContain('<h3>Metrics</h3><dl class="metrics"><dt>p95 &#60;ms&#62;</dt><dd>812.4</dd><dt>items</dt><dd>3</dd></dl>')
      expect(html).toContain('<a href="#" data-file=".intended/artifacts/x/screenshot.png">screenshot</a>')
      expect(html).toContain('<pre class="rerun">intended run --id &#39;cart.intent.ts::Cart &#62; a &#60;b&#62;discount&#60;/b&#62; applies&#39;</pre>')
    })

  intent('the inspector shows the line diff of nested values, marked by side')
    .given('a failure with a line diff', () => ({
      error: { message: 'expected value to equal [ { label: [Array] } ]', expected: '[ { label: [Array] } ]', actual: '[ { label: [Array] } ]', diff: '  {\n-   icon: <b>\n+   icon: c\n  }' },
    }))
    .when('rendering it', ({ error }) => ({
      html: inspectorBody(meta('cart.intent.ts', 'nested'), { status: 'failed', durationMs: 1, attempt: 1, error, artifacts: [], steps: [] }),
    }))
    .then('the diff shows instead of the one-line summaries, escaped, with each side colored', ({ html }) => {
      expect(html).toContain('<pre class="lines">  {\n<span class="expected">-   icon: &#60;b&#62;</span>\n<span class="actual">+   icon: c</span>\n  }</pre>')
      expect(html).not.toContain('<h4>Expected</h4>')
    })

  intent('the inspector has a hint when nothing is selected, and a not-run intent shows its steps')
    .given('an intent that has not run', () => ({ intent: meta('cart.intent.ts', 'totals add up') }))
    .when('rendering nothing, then the intent', ({ intent }) => ({ empty: inspectorBody(undefined, undefined), idle: inspectorBody(intent, undefined) }))
    .then('the hint explains what shows here', ({ empty }) => expect(empty).toContain('Select an intent in Features or Steps'))
    .and('the intent reads as not run, with its steps and no failure', ({ idle }) => {
      expect(idle).toContain('not run yet · ')
      expect(idle).toContain('<span class="kw">then</span>')
      expect(idle).not.toContain('Failure')
    })

  intent('the inspector page allows no remote content and runs only its own script')
    .given('a page', () => ({ html: inspectorHtml('<p>body</p>', { source: 'vscode-webview://x', nonce: 'abc123' }) }))
    .then('the policy denies by default and allows the nonce', ({ html }) =>
      expect(html).toContain(`content="default-src 'none'; style-src vscode-webview://x 'unsafe-inline'; script-src 'nonce-abc123';"`),
    )
    .and('the one script carries the nonce', ({ html }) => expect(html.match(/<script/g)).toHaveLength(1))
})
