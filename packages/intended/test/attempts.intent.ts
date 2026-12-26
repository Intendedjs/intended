import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, type RunEvent } from 'intended'
import { runEvents, tempProject } from './helpers.ts'

const SOURCE = `import { intent, expect } from 'intended'
intent('steady', () => {})
intent('last passes', (_, t) => expect(t.attempt).not.toBe(2))
intent('last fails', (_, t) => expect(t.attempt).not.toBe(3))
intent('last skips', (_, t) => { if (t.attempt === 3) t.skip(); expect(t.attempt).toBe(1) })
`

/** Each attempt's own result, read the way a consumer should: `attemptStatus ?? status`. */
const own = (events: RunEvent[], title: string) =>
  events.flatMap((e) => (e.type === 'intent:end' && e.title === title ? [`${e.attempt} ${e.attemptStatus ?? e.status}`] : []))
const final = (events: RunEvent[], title: string) => events.find((e) => e.type === 'intent:end' && e.title === title && e.final)

for (const pool of ['threads', 'processes']) {
  intent(`the event stream tells repeats from retries and keeps every attempt's own result (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'attempts.intent.ts'), SOURCE)

    for (const rate of [[], ['--pass-rate', '1']]) {
      const { events } = await runEvents(dir, ['--pool', pool, '--repeat', '3', ...rate])
      expect(events[0]).toMatchObject({ type: 'run:start', repeat: 3 })
      expect(own(events, 'steady')).toEqual(['1 passed', '2 passed', '3 passed'])
      expect(own(events, 'last passes')).toEqual(['1 passed', '2 failed', '3 passed'])
      expect(own(events, 'last fails')).toEqual(['1 passed', '2 passed', '3 failed'])
      expect(own(events, 'last skips')).toEqual(['1 passed', '2 failed', '3 skipped'])
      // The final status still covers all the repeats.
      expect(final(events, 'last passes')).toMatchObject({ status: rate.length ? 'failed' : 'flaky', attemptStatus: 'passed' })
      // It is left out when it would only repeat the status.
      expect(final(events, 'steady')).not.toHaveProperty('attemptStatus')
    }

    writeFileSync(join(dir, 'attempts.intent.ts'), `import { intent, expect } from 'intended'
intent('second try', (_, t) => expect(t.attempt).toBe(2))
`)
    const { events } = await runEvents(dir, ['--pool', pool, '--retries', '2'])
    expect(events[0]).not.toHaveProperty('repeat')
    expect(own(events, 'second try')).toEqual(['1 failed', '2 passed'])
    expect(final(events, 'second try')).toMatchObject({ status: 'flaky', attemptStatus: 'passed' })
  })
}

intent('a worker that dies reports the attempt it died on', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'dies.intent.ts'), `import { intent } from 'intended'
intent('dies', (_, t) => { if (t.attempt === 3) process.exit(3) })
`)
  const { events } = await runEvents(dir, ['--pool', 'processes', '--repeat', '5'])
  expect(own(events, 'dies')).toEqual(['1 passed', '2 passed', '3 crashed'])
})
