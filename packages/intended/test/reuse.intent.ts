import { intent, expect, feature, type RunEvent } from 'intended'
import { aProject, cli, runEvents } from './helpers.ts'

type Listed = { intents: { id: string; file: string; loc: string; steps: { keyword: string; title: string; loc?: string; group?: { title: string; loc?: string; defined?: string } }[] }[] }
const loadErrors = (events: RunEvent[]) => events.flatMap((e) => (e.type === 'run:error' ? [e.message] : []))

feature('Reusable setup and tests', () => {
  intent('tests declared by a shared helper belong to each intent file that uses them')
    .given(aProject('reuse'))
    .when('listing', async ({ dir }) => ({ list: JSON.parse((await cli(dir, ['list', '--json', 'checking.intent.ts', 'savings.intent.ts'])).stdout) as Listed }))
    .then('each file gets its own copy, with its own ID', ({ list }) =>
      expect(list.intents.map((i) => [i.id, i.file])).toEqual([
        ['checking.intent.ts::checking: a deposit adds up', 'checking.intent.ts'],
        ['checking.intent.ts::a rich customer is not healthy', 'checking.intent.ts'],
        ['savings.intent.ts::savings: a deposit adds up', 'savings.intent.ts'],
      ]),
    )
    .and('locations still point at the shared code, so editors open it', ({ list }) => expect(list.intents[2]!.loc).toBe('shared/setup.ts:17:3'))

  intent('a steps() group adds each of its steps, with where each is written, where the group is defined and where it was added')
    .given(aProject('reuse'))
    .when('listing', async ({ dir }) => ({ list: JSON.parse((await cli(dir, ['list', '--json', 'checking.intent.ts'])).stdout) as Listed }))
    .then('the steps are listed one by one', ({ list }) =>
      expect(list.intents[1]!.steps).toEqual([
        { kind: 'given', keyword: 'given', title: 'a customer', loc: 'shared/setup.ts:7:6', group: { title: 'a funded customer', loc: 'checking.intent.ts:7:4', defined: 'shared/setup.ts:5:32' } },
        { kind: 'given', keyword: 'and', title: 'an account with $10', loc: 'shared/setup.ts:8:6', group: { title: 'a funded customer', loc: 'checking.intent.ts:7:4', defined: 'shared/setup.ts:5:32' } },
        { kind: 'given', keyword: 'and', title: 'a deposit of 5', loc: 'shared/setup.ts:9:6', group: { title: 'a funded customer', loc: 'checking.intent.ts:7:4', defined: 'shared/setup.ts:5:32' } },
        { kind: 'given', keyword: 'and', title: 'a fortune', loc: 'checking.intent.ts:8:4' },
        { kind: 'then', keyword: 'then', title: 'the customer is ada', loc: 'checking.intent.ts:9:4' },
        { kind: 'then', keyword: 'and', title: 'the balance is positive', loc: 'shared/setup.ts:13:6', group: { title: 'a healthy account', loc: 'checking.intent.ts:10:4', defined: 'shared/setup.ts:12:32' } },
        { kind: 'then', keyword: 'and', title: 'the balance is under 100', loc: 'shared/setup.ts:13:91', group: { title: 'a healthy account', loc: 'checking.intent.ts:10:4', defined: 'shared/setup.ts:12:32' } },
      ]),
    )

  intent('every step of a group runs and reports its own status')
    .given(aProject('reuse'))
    .when('running', async ({ dir }) => ({ run: await runEvents(dir, ['checking.intent.ts', 'savings.intent.ts']) }))
    .then('the shared tests pass in both files', ({ run }) => expect(run.events.at(-1)).toMatchObject({ type: 'run:end', passed: 2, failed: 1 }))
    .and('one failing check fails only that step', ({ run }) =>
      expect(
        run.events.flatMap((e) => (e.type === 'step:end' && e.id === 'checking.intent.ts::a rich customer is not healthy' ? [`${e.title}: ${e.status}`] : [])),
      ).toEqual([
        'a customer: passed',
        'an account with $10: passed',
        'a deposit of 5: passed',
        'a fortune: passed',
        'the customer is ada: passed',
        'the balance is positive: passed',
        'the balance is under 100: failed',
      ]),
    )

  intent('a group of mixed kinds, or one added in the wrong place, is a load error')
    .given(aProject('reuse'))
    .when('running the broken files', async ({ dir }) => ({ run: await runEvents(dir, ['broken']) }))
    .then('mixing kinds says how groups fit', ({ run }) =>
      expect(loadErrors(run.events)).toContain(
        'failed to load broken/mixed.intent.ts: steps("setup and check") mixes given and then steps. A group holds one kind, so it fits in .given(), .when() or .then()',
      ),
    )
    .and('a misplaced group names the right method', ({ run }) =>
      expect(loadErrors(run.events)).toContain('failed to load broken/misplaced.intent.ts: "misplaced": steps("checks") holds then steps, so it goes in .then()'),
    )
})
