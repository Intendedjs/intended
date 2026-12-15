import { intent, expect, feature, createClock, seededRandom, type RunEvent } from 'intended'
import { aProject, finalEnd, runEvents } from './helpers.ts'

const order = (events: RunEvent[]) => events.flatMap((e) => (e.type === 'intent:start' ? [e.title] : []))

feature('Seeds', () => {
  intent('the same seed gives the same order; a different seed shuffles')
    .given(aProject('selection'))
    .when('running with seeds 1, 1 and 2', async ({ dir }) => {
      const args = (seed: number) => ['more.intent.ts', '--isolation', 'serial', '--seed', String(seed)]
      const first = await runEvents(dir, args(1))
      return {
        start: first.events[0],
        a: order(first.events),
        b: order((await runEvents(dir, args(1))).events),
        c: order((await runEvents(dir, args(2))).events),
      }
    })
    .then('seed 1 is reproducible', ({ a, b }) => expect(a).toEqual(b))
    .and('seed 2 differs', ({ a, c }) => expect(a).not.toEqual(c))
    .and('the seed is reported in run:start', ({ start }) => expect(start).toMatchObject({ type: 'run:start', seed: 1 }))

  // "lands tails" passes with no seed (seed 0) and fails with seed 1, so a rerun that drops the seed passes by mistake.
  intent('a failure under --seed reruns with the same seed')
    .given(aProject('seeded'))
    .when('it fails with --seed 1', async ({ dir }) => ({ first: await runEvents(dir, ['--seed', '1']) }))
    .then('the printed rerun command carries the seed', ({ first }) =>
      expect(finalEnd(first.events, 'lands tails')).toMatchObject({ status: 'failed', rerun: "intended run --id 'coin.intent.ts::lands tails' --seed 1" }),
    )
    .and('rerun --failed replays the seed and fails again', async ({ dir }) => {
      const again = await runEvents(dir, ['rerun', '--failed'])
      expect(again.events[0]).toMatchObject({ type: 'run:start', seed: 1 })
      expect(finalEnd(again.events, 'lands tails').status).toBe('failed')
    })
    .and('an explicit --seed on rerun wins', async ({ dir }) => {
      const other = await runEvents(dir, ['rerun', '--failed', '--seed', '2'])
      expect(other.events[0]).toMatchObject({ type: 'run:start', seed: 2 })
    })

  intent('seededRandom is deterministic and uniform enough', () => {
    const r1 = seededRandom(42)
    const r2 = seededRandom(42)
    const xs = Array.from({ length: 1000 }, () => r1())
    expect(xs.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => r2()))
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true)
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length
    expect(mean).toBeCloseTo(0.5, 1)
  })
})

feature('Manual clock', () => {
  intent('timers fire in order as time advances')
    .given('a clock at 1000', () => ({ clock: createClock(1000), fired: [] as string[] }))
    .when('scheduling three timers and cancelling one', ({ clock, fired }) => {
      clock.setTimeout(() => fired.push('b'), 200)
      clock.setTimeout(() => fired.push('a'), 100)
      const id = clock.setTimeout(() => fired.push('never'), 150)
      clock.clearTimeout(id)
      clock.setTimeout(() => clock.setTimeout(() => fired.push('nested'), 10), 50)
    })
    .and('advancing 250ms', ({ clock }) => clock.tick(250))
    .then('they fired in time order', ({ fired }) => expect(fired).toEqual(['nested', 'a', 'b']))
    .and('now advanced', ({ clock }) => {
      expect(clock.now()).toBe(1250)
      expect(clock.date().getTime()).toBe(1250)
    })
})

feature('Flake detection', () => {
  intent('--retries reports fail-then-pass as flaky and keeps both attempts')
    .given(aProject('flaky'))
    .when('running with one retry', async ({ dir }) => ({ run: await runEvents(dir, ['--retries', '1', '--grep', 'first attempt']) }))
    .then('the final status is flaky', ({ run }) => expect(finalEnd(run.events, 'fails on the first attempt only')).toMatchObject({ status: 'flaky', attempt: 2 }))
    .and('the first attempt is in the stream', ({ run }) =>
      expect(run.events.filter((e) => e.type === 'intent:end').map((e) => [(e as { status: string }).status, (e as { final: boolean }).final])).toEqual([
        ['failed', false],
        ['flaky', true],
      ]),
    )
    .and('flaky does not fail the run', ({ run }) => expect(run.code).toBe(0))

  intent('--repeat detects a seeded flaky intent and leaves stable ones alone')
    .given(aProject('flaky'))
    .when('repeating 10 times with seed 7', async ({ dir }) => ({ run: await runEvents(dir, ['--repeat', '10', '--seed', '7']) }))
    .then('the coin flip is flaky', ({ run }) => expect(finalEnd(run.events, 'coin flip').status).toBe('flaky'))
    .and('the stable intent passed', ({ run }) => expect(finalEnd(run.events, 'stable')).toMatchObject({ status: 'passed', attempt: 10 }))
    .and('the always-failing intent failed', ({ run }) => expect(finalEnd(run.events, 'always fails').status).toBe('failed'))
    .and('repeats are reproducible with the same seed', async ({ dir, run }) => {
      const again = await runEvents(dir, ['--repeat', '10', '--seed', '7', '--grep', 'coin'])
      const outcomes = (r: RunEvent[]) => r.filter((e) => e.type === 'intent:end' && e.title === 'coin flip').map((e) => (e as { status: string }).status)
      expect(outcomes(again.events)).toEqual(outcomes(run.events))
    })
})
