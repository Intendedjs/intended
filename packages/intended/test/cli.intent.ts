import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, feature } from 'intended'
import { aProject, cli, finalEnd, runEvents } from './helpers.ts'

feature('Discovery', () => {
  intent('list --json returns the intent tree without running any step')
    .given(aProject('basic'))
    .when('listing', async ({ dir }) => {
      const r = await cli(dir, ['list', '--json'])
      return { code: r.code, tree: JSON.parse(r.stdout) as { v: number; intents: Array<{ id: string; steps: unknown[]; loc: string; features: string[] }> } }
    })
    .then('it exits 0', ({ code }) => expect(code).toBe(0))
    .and('IDs are file::feature path > title', ({ tree }) => {
      const ids = tree.intents.map((i) => i.id)
      expect(ids.slice(0, 3)).toEqual([
        'account.intent.ts::withdrawing cash',
        'account.intent.ts::depositing cash',
        'account.intent.ts::Statements > a statement lists the balance',
      ])
      expect(ids.slice(5)).toEqual(['account.intent.ts::closing an account', 'account.intent.ts::interest accrues monthly'])
    })
    .and('each rows get hashed IDs', ({ tree }) => {
      expect(tree.intents[3]!.id).toMatch(/^account\.intent\.ts::adding 1 and 2 \[[0-9a-z]{7}\]$/)
      expect(tree.intents[4]!.id).toMatch(/^account\.intent\.ts::adding 2 and 2 \[[0-9a-z]{7}\]$/)
    })
    .and('steps and locations are included', ({ tree }) => {
      expect(tree.intents[0]).toMatchObject({ loc: 'account.intent.ts:15:1', features: [] })
      expect(tree.intents[0]!.steps).toHaveLength(4)
      expect(tree.intents[0]!.steps[3]).toEqual({ kind: 'then', keyword: 'and', title: 'a receipt is issued', loc: 'account.intent.ts:19:4' })
    })
    .and('features carry where they are declared, for editors', ({ tree }) => {
      expect(tree.intents[2]).toMatchObject({ features: ['Statements'], featureLocs: ['account.intent.ts:29:1'] })
      expect(tree.intents[0]).not.toHaveProperty('featureLocs')
    })

  intent('IDs are stable when unrelated intents are added or reordered')
    .given(aProject('basic'))
    .when('listing before and after prepending an intent', async ({ dir }) => {
      const ids = async () => (JSON.parse((await cli(dir, ['list', '--json'])).stdout) as { intents: { id: string }[] }).intents.map((i) => i.id).sort()
      const before = await ids()
      const file = join(dir, 'account.intent.ts')
      writeFileSync(file, readFileSync(file, 'utf8').replace("intent('withdrawing cash')", "intent('a new first intent', () => {})\n\nintent('withdrawing cash')"))
      return { before, after: await ids() }
    })
    .then('every old ID still exists', ({ before, after }) => expect(after.filter((id) => !id.includes('a new first intent'))).toEqual(before))

  intent('declaration errors are reported per file and do not stop other files')
    .given(aProject('declaration'))
    .when('running', ({ dir }) => runEvents(dir))
    .then('it exits 1', ({ code }) => expect(code).toBe(1))
    .and('step order errors name the intent', ({ events }) =>
      expect(events.filter((e) => e.type === 'run:error').map((e) => (e as { message: string }).message)).toContain(
        'failed to load order.intent.ts: "out of order": given cannot follow when. Order is given → when → then.',
      ),
    )
    .and('duplicate IDs are rejected', ({ events }) =>
      expect(events.filter((e) => e.type === 'run:error').map((e) => (e as { message: string }).message)).toContain(
        'failed to load duplicate.intent.ts: duplicate intent id "duplicate.intent.ts::same title". Titles must be unique within a file and feature; for intents made in a loop, put something unique in the title, such as the index.',
      ),
    )
    .and('the valid file still ran', ({ events }) => expect(finalEnd(events, 'loads fine').status).toBe('passed'))
})

feature('Exit codes', () => {
  intent('0 when everything passes, 1 on failure')
    .given(aProject('basic'))
    .when('running a passing and a failing selection', async ({ dir }) => ({
      pass: await cli(dir, ['--grep', 'depositing']),
      fail: await cli(dir, ['--grep', 'withdrawing']),
    }))
    .then('passing exits 0 with a one-line summary', ({ pass }) => {
      expect(pass.code).toBe(0)
      expect(pass.stdout.trim().split('\n')).toHaveLength(1)
    })
    .and('failing exits 1', ({ fail }) => expect(fail.code).toBe(1))

  intent('3 when nothing matches, 0 with --pass-with-no-intents')
    .given(aProject('basic'))
    .when('running a selection that matches nothing', async ({ dir }) => ({
      none: await cli(dir, ['--grep', 'zzz']),
      allowed: await cli(dir, ['--grep', 'zzz', '--pass-with-no-intents']),
    }))
    .then('exit 3 with a clear message', ({ none }) => {
      expect(none.code).toBe(3)
      expect(none.stdout).toContain('error: no intents matched the filters')
    })
    .and('exit 0 when allowed', ({ allowed }) => expect(allowed.code).toBe(0))

  intent('2 on usage errors')
    .given(aProject('basic'))
    .when('passing bad flags', async ({ dir }) => ({
      unknown: await cli(dir, ['--nope']),
      isolation: await cli(dir, ['--isolation', 'weird']),
      shard: await cli(dir, ['--shard', '5/4']),
    }))
    .then('unknown flags exit 2 and print help', ({ unknown }) => {
      expect(unknown.code).toBe(2)
      expect(unknown.stderr).toContain("Unknown option '--nope'")
      expect(unknown.stderr).toContain('Usage')
    })
    .and('bad isolation exits 2', ({ isolation }) => expect(isolation.code).toBe(2))
    .and('bad shard exits 2', ({ shard }) => expect(shard.code).toBe(2))

  intent('--help prints usage', async () => {
    const r = await cli(process.cwd(), ['--help'])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('intended list [--json]')
  })
})

feature('Reruns', () => {
  intent('rerun --failed runs exactly the last run\'s failures')
    .given(aProject('basic'))
    .when('running everything, then rerunning failures', async ({ dir }) => {
      await cli(dir, [])
      return { rerun: await runEvents(dir, ['rerun', '--failed']) }
    })
    .then('only the failing intent ran', ({ rerun }) =>
      expect(rerun.events.filter((e) => e.type === 'intent:end').map((e) => (e as { title: string }).title)).toEqual(['withdrawing cash']),
    )

  intent('rerun with no failures says so')
    .given(aProject('basic'))
    .when('running a passing selection, then rerunning', async ({ dir }) => {
      await cli(dir, ['--grep', 'depositing'])
      return cli(dir, ['rerun', '--failed'])
    })
    .then('nothing to rerun', ({ code, stdout }) => {
      expect(code).toBe(0)
      expect(stdout).toBe('nothing to rerun: the last run had no failures\n')
    })

  intent('the printed rerun command reruns that intent')
    .given(aProject('basic'))
    .when('running, then running the printed command', async ({ dir }) => {
      const first = await cli(dir, [])
      const command = /rerun: intended (.*)/.exec(first.stdout)![1]!
      // The command is shell-quoted; split it the way a shell would for this simple case.
      const args = command.match(/'[^']*'|\S+/g)!.map((a) => a.replace(/^'|'$/g, ''))
      return { args, again: await runEvents(dir, args) }
    })
    .then('it targets one ID', ({ args }) => expect(args).toEqual(['run', '--id', 'account.intent.ts::withdrawing cash']))
    .and('exactly that intent ran', ({ again }) => expect(again.events.filter((e) => e.type === 'intent:end')).toHaveLength(1))
})

feature('Bail', () => {
  intent('--bail stops scheduling after the first failure')
    .given(aProject('flaky'))
    .when('running serially with bail', ({ dir }) => runEvents(dir, ['--isolation', 'serial', '--bail']))
    .then('only intents up to the first failure ran', ({ events }) =>
      expect(events.filter((e) => e.type === 'intent:end').map((e) => (e as { title: string }).title)).toEqual(['fails on the first attempt only']),
    )
})

feature('Config', () => {
  intent('config settings apply and CLI flags win')
    .given(aProject('basic'))
    .when('adding a config with isolation intent', async ({ dir }) => {
      writeFileSync(join(dir, 'intended.config.ts'), "import { defineConfig } from 'intended'\nexport default defineConfig({ isolation: 'intent', workers: 2 })\n")
      const fromConfig = await runEvents(dir)
      const fromFlag = await runEvents(dir, ['--isolation', 'serial'])
      return { fromConfig: fromConfig.events[0], fromFlag: fromFlag.events[0] }
    })
    .then('config is used', ({ fromConfig }) => expect(fromConfig).toMatchObject({ type: 'run:start', isolation: 'intent', workers: 2 }))
    .and('flags override config', ({ fromFlag }) => expect(fromFlag).toMatchObject({ type: 'run:start', isolation: 'serial', workers: 1 }))

  intent('a broken config is a usage error')
    .given(aProject('basic'))
    .when('the config has no default export', async ({ dir }) => {
      writeFileSync(join(dir, 'intended.config.ts'), 'export const x = 1\n')
      return cli(dir, [])
    })
    .then('exit 2 with the reason', ({ code, stdout }) => {
      expect(code).toBe(2)
      expect(stdout).toContain('must export a config object as default')
    })
})

intent('--version prints the package version')
  .given(aProject('basic'))
  .when('asking for it', async ({ dir }) => ({ long: await cli(dir, ['--version']), short: await cli(dir, ['-v']) }))
  .then('both print the version from package.json and exit 0', ({ long, short }) => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
    expect(long).toMatchObject({ code: 0, stdout: `${version}\n` })
    expect(short.stdout).toBe(long.stdout)
  })
