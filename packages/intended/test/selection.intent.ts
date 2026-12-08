import { intent, expect, feature, type RunEvent } from 'intended'
import { aProject, cli, runEvents } from './helpers.ts'

const ran = (events: RunEvent[]) => events.flatMap((e) => (e.type === 'intent:end' && e.final ? [e.title] : [])).sort()

feature('Filters', () => {
  intent.each([
    { flag: '--tag fast', args: ['--tag', 'fast'], expected: ['fast one'] },
    { flag: '--tag slow', args: ['--tag', 'slow'], expected: ['db one', 'slow one'] },
    { flag: '--exclude-tag slow', args: ['--exclude-tag', 'slow', 'tags.intent.ts'], expected: ['charges a card', 'fast one', 'refunds a card', 'skipped one', 'todo one', 'untagged'] },
    { flag: '--grep', args: ['--grep', 'CARD'], expected: ['charges a card', 'refunds a card'] },
    { flag: '--id', args: ['--id', 'tags.intent.ts::untagged'], expected: ['untagged'] },
    { flag: '--id feature prefix', args: ['--id', 'tags.intent.ts::Billing > '], expected: ['charges a card', 'refunds a card'] },
    { flag: 'path argument', args: ['more.intent.ts', '--grep', 'numbered [12]$'], expected: ['numbered 1', 'numbered 2'] },
  ])('$flag selects the right intents', (it, row) =>
    it
      .given(aProject('selection'))
      .when(`running with ${row.args.join(' ')}`, async ({ dir }) => ({ run: await runEvents(dir, row.args) }))
      .then('exactly the expected intents ran', ({ run }) => expect(ran(run.events)).toEqual(row.expected)),
  )

  intent('skip and todo are reported, not run')
    .given(aProject('selection'))
    .when('running the tags file', async ({ dir }) => ({ run: await runEvents(dir, ['tags.intent.ts']) }))
    .then('their statuses', ({ run }) => {
      const status = (title: string) => run.events.find((e) => e.type === 'intent:end' && e.title === title)
      expect(status('skipped one')).toMatchObject({ status: 'skipped' })
      expect(status('todo one')).toMatchObject({ status: 'todo' })
    })
    .and('they are counted', ({ run }) => expect(run.events.at(-1)).toMatchObject({ type: 'run:end', skipped: 1, todo: 1, passed: 6 }))
})

feature('.only', () => {
  intent('.only narrows the run across every file, even in parallel')
    .given(aProject('only'))
    .when('running', async ({ dir }) => ({ run: await runEvents(dir, ['--workers', '2']) }))
    .then('only the focused intent ran', ({ run }) => expect(ran(run.events)).toEqual(['focused']))

  intent('.only is an error in CI unless allowed')
    .given(aProject('only'))
    .when('running with CI set', async ({ dir }) => ({
      blocked: await cli(dir, [], { CI: 'true' }),
      allowed: await cli(dir, ['--allow-only'], { CI: 'true' }),
    }))
    .then('it exits 2 and names the intent', ({ blocked }) => {
      expect(blocked.code).toBe(2)
      expect(blocked.stdout).toContain('.only found in CI: focus.intent.ts::focused')
    })
    .and('--allow-only lets it run', ({ allowed }) => expect(allowed.code).toBe(0))
})

feature('Sharding', () => {
  intent('shards are disjoint and together cover every intent')
    .given(aProject('selection'))
    .when('running 3 shards', async ({ dir }) => ({
      shards: await Promise.all([1, 2, 3].map(async (i) => ran((await runEvents(dir, ['--shard', `${i}/3`, 'more.intent.ts'])).events))),
    }))
    .then('no intent runs twice', ({ shards }) => expect(new Set(shards.flat()).size).toBe(shards.flat().length))
    .and('all 7 run', ({ shards }) => expect(shards.flat()).toHaveLength(7))
    .and('shards are balanced', ({ shards }) => expect(shards.map((s) => s.length).sort()).toEqual([2, 2, 3]))
})
