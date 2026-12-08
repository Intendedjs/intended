import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, feature, type RunEvent } from 'intended'
import { aProject, runEvents } from './helpers.ts'

type Span = { id: string; worker: number; start: number; end: number }

/** Timing records printed by the fixture's track() helper. */
const spans = (events: RunEvent[]): Span[] =>
  events.flatMap((e) => (e.type === 'log' && e.text.startsWith('{"mark":"span"') ? [JSON.parse(e.text) as Span] : []))
const title = (id: string) => id.split('::')[1]!
const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end

feature('Isolation', () => {
  intent('file isolation keeps each file on one worker, in declaration order')
    .given(aProject('scheduling'))
    .when('running with 3 workers', async ({ dir }) => ({ run: await runEvents(dir, ['--workers', '3']) }))
    .then('each file ran on a single worker', ({ run }) => {
      const byFile = Map.groupBy(spans(run.events), (s) => s.id.split('::')[0])
      for (const items of byFile.values()) expect(new Set(items.map((s) => s.worker)).size).toBe(1)
    })
    .and('intents of a file ran in order', ({ run }) => {
      const a = spans(run.events).filter((s) => s.id.startsWith('a.intent.ts')).sort((x, y) => x.start - y.start)
      expect(a.map((s) => title(s.id))).toEqual(['a1', 'a2', 'a3'])
    })
    .and('files ran in parallel', ({ run }) => expect(new Set(spans(run.events).map((s) => s.worker)).size).toBeGreaterThan(1))

  intent('intent isolation spreads one file across workers')
    .given(aProject('scheduling'))
    .when('running a single file with 3 workers', async ({ dir }) => ({ run: await runEvents(dir, ['a.intent.ts', '--isolation', 'intent', '--workers', '3']) }))
    .then('more than one worker ran it', ({ run }) => expect(new Set(spans(run.events).map((s) => s.worker)).size).toBeGreaterThan(1))

  intent('serial isolation uses one worker and runs nothing in parallel')
    .given(aProject('scheduling'))
    .when('running', async ({ dir }) => ({ run: await runEvents(dir, ['--isolation', 'serial', 'a.intent.ts', 'b.intent.ts']) }))
    .then('one worker', ({ run }) => expect(run.events[0]).toMatchObject({ type: 'run:start', workers: 1 }))
    .and('no spans overlap', ({ run }) => {
      const s = spans(run.events)
      for (const a of s) for (const b of s) if (a !== b) expect(overlaps(a, b)).toBe(false)
    })
})

feature('Concurrency', () => {
  intent('intent.concurrent intents overlap inside one worker')
    .given(aProject('scheduling'))
    .when('running the concurrent file', async ({ dir }) => ({ run: await runEvents(dir, ['concurrent.intent.ts', '--workers', '1']) }))
    .then('all three overlap', ({ run }) => {
      const [a, b, c] = spans(run.events)
      expect(overlaps(a!, b!) && overlaps(b!, c!) && overlaps(a!, c!)).toBe(true)
    })
    .and('output is attributed to the right intent even while they overlap', ({ run }) => {
      const logs = run.events.filter((e) => e.type === 'log' && e.text.includes('"mark":"span"'))
      expect(logs).toHaveLength(3)
      for (const e of logs) expect((e as { id?: string }).id).toBe((JSON.parse((e as { text: string }).text) as Span).id)
    })

  intent('serial-tagged intents run with nothing else in flight')
    .given(aProject('scheduling'))
    .when('running everything with 3 workers', async ({ dir }) => ({ run: await runEvents(dir, ['--workers', '3']) }))
    .then('the serial span overlaps no other span', ({ run }) => {
      const all = spans(run.events)
      const alone = all.find((s) => title(s.id) === 'runs alone')!
      expect(all.filter((s) => s !== alone && overlaps(s, alone))).toEqual([])
    })
})

feature('Duration-aware scheduling', () => {
  intent('durations are recorded and used to start the longest file first')
    .given(aProject('scheduling'))
    .when('running once to record, then again with one worker', async ({ dir }) => {
      await runEvents(dir, ['a.intent.ts', 'concurrent.intent.ts'])
      const durations = JSON.parse(readFileSync(join(dir, '.intended/durations.json'), 'utf8')) as Record<string, number>
      return { durations, second: await runEvents(dir, ['a.intent.ts', 'concurrent.intent.ts', '--workers', '1']) }
    })
    .then('every passing intent has a duration', ({ durations }) => expect(Object.keys(durations)).toHaveLength(6))
    .and('the slower concurrent file started first', ({ second }) =>
      expect(second.events.find((e) => e.type === 'intent:start')).toMatchObject({ file: 'concurrent.intent.ts' }),
    )
})
